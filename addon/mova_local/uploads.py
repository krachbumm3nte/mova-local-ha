"""Robot upload server, plain HTTP on upload_http_port (PROTOCOL §6).

PUT/POST under a known prefix streams to `<target>.part` in 64 KiB pieces, then renames it (atomic).
Every other method gets 200 "ok" with Allow: the robot probes first and gives up on a 405.
GET and HEAD under /voice/ are the voice-pack file route (EXTRAS §5.1), matched before that answer.
GET and HEAD under /mapvault/ serve a map-vault archive for a restore (PHASE2 §B3): to the robot only, and only
a name the vault issued (mapvault.Vault.issue). After each stored upload the vault (if any) gets a copy (§B3 step 1).

"The robot" is device_ip when set, else the address of the robot's first accepted MQTT CONNECT (robot_ip(), the same
address the hub falls back to). Without either, no upload reaches the vault or the live map and nothing is served.
Uploads from other hosts are refused only while device_ip is set (a learned address may change with DHCP).
"""
import asyncio
import logging
import os

from . import frames, httpd, voices
from .broker import _peer_ip

log = logging.getLogger(__name__)

PREFIXES = ("/iot/tmp/000000/", "/device-log/pack/000000/", "/upload/")
MAX_UPLOAD = 1 << 30  # PROTOCOL §6: at least 1 GiB
ALLOW = "PUT, POST, GET, HEAD, OPTIONS"


class Uploads:
    def __init__(self, store, device_ip="", vault=None, on_frame=None, robot_ip=None):
        self.store = store
        self.device_ip = device_ip
        self.robot_ip = robot_ip  # () -> the robot's learned MQTT peer address or None; used while device_ip is empty
        self.vault = vault
        self.on_frame = on_frame  # called with the I-frame of a live map upload (/0, /1), see _live_frame
        self._warned = self._voice_warned = self._skip_warned = False

    async def handle(self, req):
        if req.method in ("GET", "HEAD") and (req.path + "/").startswith("/voice/"):
            return await self._voice(req)
        if req.method in ("GET", "HEAD") and (req.path + "/").startswith("/mapvault/"):
            return await self._mapvault(req)
        if req.method not in ("PUT", "POST"):
            return 200, "ok", {"Allow": ALLOW}
        if self.device_ip:
            peer = _peer_ip(req.peer or "")
            if peer is None or peer != _peer_ip(self.device_ip):  # an unparseable device_ip refuses all, as broker
                return 403, "forbidden", {}  # inferred: only the robot writes uploads
        elif not self._warned:
            self._warned = True
            log.warning("device_ip not set: accepting uploads from any address")
        prefix = next((p for p in PREFIXES if req.path.startswith(p)), None)
        if prefix is None:
            return 404, "not found", {}
        try:
            # under /upload/ the object keeps its camera/... part, as given (PROTOCOL §6)
            target = self.store.resolve_upload(req.path[len(prefix):])
        except ValueError:
            return 400, "bad object name", {}
        if target.name.endswith(".part"):
            return 400, "bad object name", {}  # inferred: never let an upload pose as another one's partial file
        part = target.with_name(target.name + ".part")
        target.parent.mkdir(parents=True, exist_ok=True)
        size = 0
        try:
            # shortcut: blocking writes of 64 KiB pieces in the event loop; move to a thread if uploads stall the API
            with open(part, "wb") as f:
                async for piece in req.chunks(MAX_UPLOAD):
                    f.write(piece)
                    size += len(piece)
            os.replace(part, target)
        except BaseException:
            part.unlink(missing_ok=True)
            raise
        log.info("upload stored under %s (%d bytes)", prefix, size)  # R6: the object name carries the DID
        robot = self._from_device(req)  # else any LAN host could seed the vault or the live map
        if not robot and not self._skip_warned and (self.vault is not None or self.on_frame is not None):
            self._skip_warned = True  # once: the reason map backups wait in vain
            log.warning("an upload did not come from the robot's address (device_ip, or the address of its MQTT "
                        "connection: %s): not used for map backups or the live map",
                        "set" if self.device_ip else "known" if self._robot_ip() else "not known yet")
        if self.vault is not None and robot:
            try:
                await asyncio.to_thread(self.vault.on_upload, prefix, req.path[len(prefix):], target)
            except Exception as e:  # the robot's upload is stored; a vault problem must not fail it
                log.warning("map vault copy failed: %s", type(e).__name__)
        if self.on_frame is not None and robot:
            frame = await asyncio.to_thread(_live_frame, req.path[len(prefix):], target)
            if frame is not None:
                self.on_frame(frame)
        return 200, "ok", {}

    async def _voice(self, req):
        """EXTRAS §5.1/§2.2: one pack file, to the robot only (device_ip, else its learned address; 403 without
        either). Only a pack the catalogue lists and whose size and MD5 match it is served."""
        if not self.device_ip and not self._robot_ip() and not self._voice_warned:
            self._voice_warned = True
            log.warning("device_ip not set and the robot has not connected yet: voice pack files are not served")
        if not self._from_device(req):
            return 403, "forbidden", {}
        name = req.path[len("/voice/"):]
        entry = voices.pack_file(name) and next((e for e in voices.catalogue() if f"{e['key']}.pack" == name), None)
        opened = entry and await asyncio.to_thread(voices.open_pack, entry)  # the checked descriptor is the one served
        if not opened:
            return 404, "not found", {}
        log.info("voice pack %s served (%d bytes)", name, opened[1])  # R6: never the peer address
        return _stream(*opened)

    async def _mapvault(self, req):
        """PHASE2 §B3 step 4, R15: the archive a restore names, to the robot only, exact issued name only."""
        if not self._from_device(req):
            return 403, "forbidden", {}
        path = self.vault.served_file(req.path[len("/mapvault/"):]) if self.vault is not None else None
        try:
            f = path and open(path, "rb")
        except OSError:
            f = None
        if not f:
            return 404, "not found", {}
        size = os.fstat(f.fileno()).st_size
        log.info("map vault file served (%d bytes)", size)
        return _stream(f, size)

    def _robot_ip(self):
        ip = self.robot_ip() if self.robot_ip is not None else None
        return _peer_ip(ip) if isinstance(ip, str) else None

    def _from_device(self, req):
        """From the robot: device_ip when set (an unparseable one refuses all), else its learned MQTT address."""
        device = _peer_ip(self.device_ip) if self.device_ip else self._robot_ip()
        return device is not None and _peer_ip(req.peer or "") == device


LIVE_OBJECTS = ("0", "1")  # PROTOCOL §7: live map frames. Live 06/12: the robot uploads /1 by itself after each map
# edit, while a 6/1 request when docked gets no upload at all, so this is the only live frame a docked robot sends.


def is_live_object(obj):
    """A live map upload, ali_dreame/<uid>/<did>/0 or /1."""
    return obj.startswith("ali_dreame/") and obj.rsplit("/", 1)[-1] in LIVE_OBJECTS


def _live_frame(obj, path):
    """The I-frame stored in a live map upload, else None. Never raises."""
    if not is_live_object(obj):
        return None
    try:
        frame = frames.decode(path.read_text())
    except (OSError, ValueError):  # UnicodeDecodeError is a ValueError
        return None
    return frame if frame.frame_type == ord("I") else None


def _stream(f, size):
    left = size

    async def read():
        nonlocal left
        piece = await asyncio.to_thread(f.read, min(httpd.CHUNK, left)) if left else b""
        left -= len(piece)
        return piece

    async def close():
        f.close()
    # httpd.Stream sends no length and ends the body by closing, so the route sets Content-Length itself
    return 200, httpd.Stream(read, close), {"Content-Type": "application/octet-stream", "Content-Length": str(size)}


class Router:
    """One upload port for several robots (extra_robots): a request goes to the Uploads whose device_ip is its peer,
    else to the first robot's, which answers it exactly as it does alone."""

    def __init__(self, first):
        self.handlers = [first]

    def add(self, handler):
        self.handlers.append(handler)

    async def handle(self, req):
        peer = _peer_ip(req.peer or "")
        own = next((h for h in self.handlers[1:] if peer is not None and h.device_ip and peer == _peer_ip(h.device_ip)),
                   None)
        return await (own or self.handlers[0]).handle(req)


async def serve(host, port, uploads):
    return await httpd.serve(host, port, uploads.handle)
