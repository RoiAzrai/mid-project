"""Compares a real user pool with user-pool.json and app-client.json. Prints each difference; exit 1 if any.

settings_check.py mfa DIR     only the MFA setting (DIR/mfa.json)
settings_check.py all DIR     the pool, its MFA, its one app client and its groups (DIR/*.json, AWS's answers)

It names settings and the expected values, never a client secret.
"""

import json
import sys
from pathlib import Path

HERE = Path(__file__).parent
GROUPS = ["patient", "therapist"]
# A pool of ours has none of these: another way to sign in, hosted pages, or code that runs at sign-in.
MUST_BE_EMPTY = ("AliasAttributes", "UsernameAttributes", "AutoVerifiedAttributes", "LambdaConfig", "SmsConfiguration",
                 "Domain", "CustomDomain")


def differences(want, have, path: str) -> list[str]:
    """Every value in `want` must be in `have`. What `have` has on top of a dict is ignored."""
    if isinstance(want, dict):
        have = have if isinstance(have, dict) else {}
        return [line for key, value in want.items() for line in differences(value, have.get(key), f"{path}.{key}")]
    if isinstance(want, list) and isinstance(have, list):
        same = sorted(json.dumps(i, sort_keys=True) for i in want) == sorted(json.dumps(i, sort_keys=True) for i in have)
    else:
        same = want == have
    return [] if same else [f"{path} must be {json.dumps(want)}"]


def check_mfa(mfa: dict) -> list[str]:
    state = mfa.get("MfaConfiguration", "missing")
    problems = [] if state == "ON" else [f"MfaConfiguration is {state}, not ON"]
    if mfa.get("SoftwareTokenMfaConfiguration", {}).get("Enabled") is not True:
        problems.append("SoftwareTokenMfaConfiguration is not enabled")
    return problems + [f"{key} must not be set" for key in ("SmsMfaConfiguration", "EmailMfaConfiguration") if mfa.get(key)]


def check_pool(pool: dict) -> list[str]:
    want = json.loads((HERE / "user-pool.json").read_text())
    schema = want.pop("Schema")
    problems = differences(want, pool, "pool")
    problems += [f"pool.{key} must not be set" for key in MUST_BE_EMPTY if pool.get(key)]
    first = pool.get("Policies", {}).get("SignInPolicy", {}).get("AllowedFirstAuthFactors", ["PASSWORD"])
    if first != ["PASSWORD"]:
        problems.append("pool.Policies.SignInPolicy must allow the password only")
    have = {item["Name"]: item for item in pool.get("SchemaAttributes", [])}
    names = {f"custom:{item['Name']}" for item in schema}
    if {name for name in have if ":" in name} != names:
        problems.append(f"the custom attributes must be exactly {sorted(names)}")
    for item in schema:
        name = f"custom:{item.pop('Name')}"
        problems += differences(item, have.get(name), name)
    return problems


def check_client(client: dict) -> list[str]:
    want = json.loads((HERE / "app-client.json").read_text())
    del want["GenerateSecret"]  # AWS does not return it: a client with a secret returns the secret
    problems = differences(want, client, "client")
    return problems + [f"client.{key} must not be set" for key in ("ClientSecret", "AllowedOAuthFlows") if client.get(key)]


def check_groups(groups: list[dict]) -> list[str]:
    exact = sorted(group["GroupName"] for group in groups) == GROUPS and not any(group.get("RoleArn") for group in groups)
    return [] if exact else [f"the groups must be exactly {GROUPS}, without a role"]


def main(mode: str, folder: str) -> int:
    def read(name: str) -> dict:
        return json.loads(Path(folder, f"{name}.json").read_text())

    problems = check_mfa(read("mfa"))
    if mode == "all":
        problems += check_pool(read("pool")["UserPool"])
        problems += check_client(read("client")["UserPoolClient"])
        problems += check_groups(read("groups")["Groups"])
    for problem in problems:
        print(f"    {problem}", file=sys.stderr)
    return 1 if problems else 0


if __name__ == "__main__":
    sys.exit(main(*sys.argv[1:]))
