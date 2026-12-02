"""`uv run --locked python -m research [--port 8765]`: serve Research on this machine only."""

import argparse

import uvicorn


def main() -> None:
    ap = argparse.ArgumentParser(description="Serve seedypod Research")
    ap.add_argument("--host", default="127.0.0.1", help="It has no login: keep it on 127.0.0.1 unless the network is yours")
    ap.add_argument("--port", type=int, default=8765)
    ap.add_argument("--reload", action="store_true", help="Restart on code changes (development)")
    args = ap.parse_args()
    uvicorn.run("research.server:app", host=args.host, port=args.port, reload=args.reload)


if __name__ == "__main__":
    main()
