"""Descriptor-relative source access. No source tree or payload is materialized."""
import io
import os
import stat

class SourceAccessError(Exception):
    pass

class SourceGuard:
    def __init__(self, root, fd, authorize):
        self.root = os.fsencode(root).rstrip(b'/') or b'/'
        self.fd = fd
        self.authorize = authorize

    def contains(self, name):
        name = os.fsencode(name)
        return name == self.root or name.startswith(self.root + b'/')

    def check(self, fd, expected):
        actual = os.fsencode(os.readlink('/proc/self/fd/' + str(fd)))
        root = os.fsencode(os.readlink('/proc/self/fd/' + str(self.fd)))
        if root != self.root or actual != expected or not self.contains(actual):
            raise SourceAccessError('unsafe_path')
        self.authorize(actual)
        return os.fstat(fd)

    def open(self, name, directory=False):
        name = os.fsencode(name)
        current = None
        try:
            if not self.contains(name):
                raise SourceAccessError('unsafe_path')
            parts = name[len(self.root):].lstrip(b'/').split(b'/') if name != self.root else []
            if any(p in (b'', b'.', b'..') for p in parts):
                raise SourceAccessError('unsafe_path')
            self.check(self.fd, self.root)
            current = os.dup(self.fd)
            for i, part in enumerate(parts):
                last = i == len(parts)-1
                flags = os.O_RDONLY | os.O_NONBLOCK | os.O_NOFOLLOW
                if directory or not last:
                    flags |= os.O_DIRECTORY
                child = os.open(part, flags, dir_fd=current)
                os.close(current)
                current = child
            metadata = self.check(current, name)
            if not stat.S_ISDIR(metadata.st_mode) and not (stat.S_ISREG(metadata.st_mode) and metadata.st_nlink == 1):
                raise SourceAccessError('unsafe_path')
            result = current
            current = None
            return result, metadata
        except (OSError, ValueError) as error:
            raise SourceAccessError('unsafe_path') from error
        finally:
            if current is not None:
                os.close(current)

    def list(self, name):
        fd, _ = self.open(name, True)
        try:
            return [os.fsencode(x) for x in os.listdir(fd)]
        except OSError as error:
            raise SourceAccessError('filesystem_denied') from error
        finally:
            os.close(fd)

    def reader(self, name):
        fd, metadata = self.open(name)
        if not stat.S_ISREG(metadata.st_mode):
            os.close(fd)
            raise SourceAccessError('unsafe_path')
        guard = self
        class Reader(io.FileIO):
            def verify(self):
                try:
                    now = guard.check(self.fileno(), os.fsencode(name))
                    if now.st_nlink != 1:
                        raise SourceAccessError('unsafe_path')
                except (SourceAccessError, OSError):
                    if hasattr(guard, 'fatal'):
                        guard.fatal('unsafe_path')
                    raise SourceAccessError('unsafe_path')
            def read(self, size=-1):
                self.verify()
                try:
                    return super().read(size)
                except OSError as error:
                    if hasattr(guard, 'fatal'):
                        guard.fatal('filesystem_denied')
                    raise SourceAccessError('filesystem_denied') from error
            def readinto(self, buffer):
                self.verify()
                try:
                    return super().readinto(buffer)
                except OSError as error:
                    if hasattr(guard, 'fatal'):
                        guard.fatal('filesystem_denied')
                    raise SourceAccessError('filesystem_denied') from error
        return Reader(fd, mode='rb', closefd=True)

def install(path_class, root, fd, authorize, fatal):
    guard = SourceGuard(root, fd, authorize)
    guard.fatal = fatal
    original_stat, original_list, original_open = path_class.setdata, path_class.listdir, path_class.open
    def checked(fn):
        try:
            return fn()
        except (SourceAccessError, OSError) as error:
            fatal('filesystem_denied' if isinstance(error, OSError) or str(error) == 'filesystem_denied' else 'unsafe_path')
    def setdata(self):
        if not guard.contains(self.name):
            return original_stat(self)
        def run():
            descriptor, self.stat = guard.open(self.name)
            os.close(descriptor)
            self.set_from_stat()
        return checked(run)
    def listdir(self):
        return checked(lambda: guard.list(self.name)) if guard.contains(self.name) else original_list(self)
    def open_file(self, mode='rb'):
        if not guard.contains(self.name):
            return original_open(self, mode)
        if mode != 'rb' or self.fileobj:
            return fatal('unsafe_path')
        return checked(lambda: guard.reader(self.name))
    path_class.setdata, path_class.listdir, path_class.open = setdata, listdir, open_file
    return guard
