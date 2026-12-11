"""Container entry point for the public same-origin Sellbird service."""

import os

import uvicorn


if __name__ == "__main__":
    uvicorn.run(
        "backend.app:app",
        host=os.environ.get("HOST", "0.0.0.0"),
        port=int(os.environ.get("PORT", "8765")),
        proxy_headers=True,
        forwarded_allow_ips="*",
        server_header=False,
        log_level="warning",
    )
