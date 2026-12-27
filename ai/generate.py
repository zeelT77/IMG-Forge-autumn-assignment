"""Generates Python types from the shared contracts:  python generate.py"""

import shutil
from importlib.resources import files
from pathlib import Path

from grpc_tools import protoc

HERE = Path(__file__).parent
CONTRACTS = HERE.parent / "contracts" / "proto"
OUT = HERE / "gen"


def main() -> None:
    shutil.rmtree(OUT, ignore_errors=True)
    OUT.mkdir(exist_ok=True)  # OneDrive sometimes keeps the empty folder
    protos = [path.relative_to(CONTRACTS).as_posix() for path in sorted(CONTRACTS.rglob("*.proto"))]
    failed = protoc.main(
        [
            "protoc",
            f"--proto_path={CONTRACTS}",
            f"--proto_path={files('grpc_tools') / '_proto'}",
            f"--python_out={OUT}",
            f"--pyi_out={OUT}",
            f"--grpc_python_out={OUT}",
            *protos,
        ]
    )
    if failed:
        raise SystemExit("could not generate code")
    print(f"generated code from {len(protos)} contracts in {OUT}")


if __name__ == "__main__":
    main()
