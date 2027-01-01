"""The deploy check of this service's own Cognito access key (deploy/instance-deploy.sh, AUTH_MODE=cognito).

    /app/.venv/bin/python cognito_check.py

It reads the pool's public keys and looks up a user that does not exist. Both change nothing. A pass means: the key
works, from this server's address, on this pool. It cannot tell whether MFA is ON (deploy/cognito-check.sh does).
"""

import sys
from urllib.request import urlopen

from cognito import CognitoError, UserPool
from config import get_settings


def main() -> int:
    settings = get_settings()
    if settings.auth_mode != "cognito":
        print("cognito: AUTH_MODE is not cognito")
        return 1
    try:
        with urlopen(settings.jwks_url, timeout=settings.auth_jwks_timeout_seconds):
            pass
        UserPool(settings).find("deploy-check-nobody")
    except CognitoError as exc:
        print(f"cognito: {exc}")  # the call and the error code only
        return 1
    except OSError as exc:
        print(f"cognito: the public keys of the pool: {type(exc).__name__}")
        return 1
    print("cognito: key and pool ok")
    return 0


if __name__ == "__main__":
    sys.exit(main())
