// Runs on the authenticated SSH host only for non-loopback HTTP. SSH forwards
// to this private Unix socket, never to the potentially changing network name.
export const localJupyterRelay = String.raw`
import asyncio
import ctypes
import ipaddress
import os
import signal
import socket
import sys


class IfAddress(ctypes.Structure):
    pass


IfAddress._fields_ = [
    ("next", ctypes.POINTER(IfAddress)), ("name", ctypes.c_char_p),
    ("flags", ctypes.c_uint), ("address", ctypes.c_void_p)
]


def assigned_addresses():
    # POSIX getifaddrs includes secondary interface addresses. Linux sockaddr
    # starts with a native sa_family_t; BSD sockaddr starts with len, family.
    libc = ctypes.CDLL(None)
    head = ctypes.POINTER(IfAddress)()
    if libc.getifaddrs(ctypes.byref(head)) != 0:
        raise OSError("getifaddrs")
    addresses = set()
    try:
        item = head
        while item:
            address = item.contents.address
            if address and item.contents.flags & 1:  # IFF_UP
                header = ctypes.string_at(address, 2)
                family = (int.from_bytes(header, sys.byteorder)
                          if sys.platform.startswith("linux") else header[1])
                if family == socket.AF_INET:
                    addresses.add(ipaddress.ip_address(ctypes.string_at(address + 4, 4)))
                elif family == socket.AF_INET6:
                    addresses.add(ipaddress.ip_address(ctypes.string_at(address + 8, 16)))
            item = item.contents.next
    finally:
        libc.freeifaddrs(head)
    return addresses


def choose_address(host, port):
    local = assigned_addresses()
    for family, _, _, _, endpoint in socket.getaddrinfo(host, port, type=socket.SOCK_STREAM):
        if family not in (socket.AF_INET, socket.AF_INET6):
            continue
        ip = ipaddress.ip_address(endpoint[0])
        if isinstance(ip, ipaddress.IPv6Address) and ip.ipv4_mapped:
            ip = ip.ipv4_mapped
        if ip.is_unspecified or ip.is_multicast or (ip.version == 6 and ip.is_link_local):
            continue
        if ip in local:
            return ip
    return None


async def copy(source, destination):
    while True:
        data = await source.read(65536)
        if not data:
            destination.write_eof()
            return
        destination.write(data)
        await destination.drain()


async def serve(host, port, directory):
    ip = choose_address(host, port)
    if ip is None:
        print("DENIED", flush=True)
        return
    address = str(ip)
    family = socket.AF_INET if ip.version == 4 else socket.AF_INET6
    active = set()

    async def relay(reader, writer):
        if len(active) >= 32:
            writer.close()
            return
        task = asyncio.current_task()
        active.add(task)
        upstream = None
        sock = None
        pumps = []
        finished = False
        try:
            if ip not in assigned_addresses():
                return
            sock = socket.socket(family, socket.SOCK_STREAM)
            sock.setblocking(False)
            sock.bind((address, 0))
            await asyncio.wait_for(loop.sock_connect(sock, (address, port)), timeout=12)
            if (ipaddress.ip_address(sock.getsockname()[0]) != ip or
                    ipaddress.ip_address(sock.getpeername()[0]) != ip or
                    ip not in assigned_addresses()):
                return
            upstream_reader, upstream = await asyncio.open_connection(sock=sock)
            sock = None  # The stream now owns the connected socket.
            pumps = [asyncio.create_task(copy(reader, upstream)),
                     asyncio.create_task(copy(upstream_reader, writer))]
            await asyncio.gather(*pumps)
            finished = True
        except (OSError, asyncio.TimeoutError):
            pass
        finally:
            if sock:
                sock.close()
            for pump in pumps:
                pump.cancel()
            for stream in (upstream, writer):
                if stream:
                    if finished:
                        stream.close()
                    else:
                        stream.transport.abort()
            active.discard(task)

    loop = asyncio.get_running_loop()
    stop = asyncio.Event()
    loop.add_reader(0, stop.set)
    for sig in (signal.SIGHUP, signal.SIGTERM, signal.SIGINT):
        loop.add_signal_handler(sig, stop.set)
    os.umask(0o077)
    # The client chose an unpredictable name before starting ssh -L. Never
    # reuse a directory or socket found there, even after an interrupted run.
    os.mkdir(directory, 0o700)
    path = os.path.join(directory, "relay")
    server = None
    try:
        server = await asyncio.start_unix_server(relay, path=path, backlog=32)
        print("READY " + address, flush=True)
        await stop.wait()
    finally:
        if server:
            server.close()
        for task in list(active):
            task.cancel()
        if active:
            await asyncio.gather(*active, return_exceptions=True)
        if server:
            await server.wait_closed()
        try:
            os.unlink(path)
        except FileNotFoundError:
            pass
        os.rmdir(directory)


asyncio.run(serve(sys.argv[1], int(sys.argv[2]), sys.argv[3]))
`;
