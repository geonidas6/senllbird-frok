"""ASGI entry point used by production and the reverse proxy."""

from sellbird.dashboard import app

__all__ = ["app"]

