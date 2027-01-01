#!/usr/bin/env python3
"""A made-up `aws` for test_cognito.sh and test_wipe_demo_data.sh: Cognito, IAM and the few lookups around them.

It never contacts AWS. It keeps its account in $FAKE_STATE (JSON), logs its arguments to $FAKE_LOG, and keeps
the JSON files it was given in $FAKE_DIR/sent-<operation>.json. It answers the exact --query of the scripts.
"""
import json
import os
import re
import sys

argv = sys.argv[1:]
with open(os.environ["FAKE_LOG"], "a") as log:
    log.write(" ".join(argv) + "\n")
state_file = os.environ["FAKE_STATE"]
state = json.load(open(state_file))
account = os.environ["FAKE_ACCOUNT"]
service, op = argv[0], argv[1]
opts, flag = {}, None
for arg in argv[2:]:
    if arg.startswith("--"):
        flag = arg[2:]
        opts[flag] = []
    else:
        opts[flag].append(arg)
one = {key: " ".join(values) for key, values in opts.items()}
query = one.get("query", "")
sent = {}
for key in ("cli-input-json", "policy-document"):
    if key in one:
        sent = json.load(open(one[key].removeprefix("file://")))
        json.dump(sent, open(f"{os.environ['FAKE_DIR']}/sent-{op}.json", "w"))


def save():
    json.dump(state, open(state_file, "w"))


def error(code, text="not found"):
    # Real messages hold the account id.
    print(f"An error occurred ({code}) when calling the operation: {text} arn:aws:x::{account}:y", file=sys.stderr)
    sys.exit(254)


def out(value):
    if isinstance(value, (dict, list)) and one.get("output") != "text":
        print(json.dumps(value))
    elif isinstance(value, list):
        print("\t".join("None" if v is None else str(v) for v in value))
    else:
        print(value)
    sys.exit(0)


if op in state.get("fail", []):
    error("AccessDeniedException", "not authorized")

pools = state["pools"]


def pool():
    found = pools.get(one.get("user-pool-id") or sent.get("UserPoolId"))
    return found or error("ResourceNotFoundException")


def user():
    name = (one.get("username") or sent.get("Username")).lower()
    return pool()["users"].get(name) or error("UserNotFoundException")


if service == "sts":
    out([account, f"arn:aws:iam::{account}:user/roi"])
elif service == "ec2" and op == "describe-addresses":
    out(["eipalloc-0fake", state["eip"], "eipassoc-0fake", "i-0fake"] if state["eip"] else "None")
elif service == "ec2" and op == "describe-instances":
    out("i-0fake")
elif service == "ssm" and op == "get-document":
    if state["session_document"] is None:
        error("InvalidDocument")
    out(json.dumps(state["session_document"]))
elif service == "cognito-idp":
    if op == "list-user-pools":
        name = re.search(r"Name=='([^']+)'", query)[1]
        out([pool_id for pool_id, p in pools.items() if p["describe"]["Name"] == name])
    elif op == "create-user-pool":
        pool_id = "us-east-1_NEW000001"
        schema = [{"Name": f"custom:{a['Name']}", **{k: v for k, v in a.items() if k != "Name"}} for a in sent["Schema"]]
        tags = dict(t.split("=") for t in one["user-pool-tags"].split(","))
        pools[pool_id] = {
            "describe": {**sent, "Id": pool_id, "Name": one["pool-name"], "UserPoolTags": tags, "MfaConfiguration": "OFF",
                         "SchemaAttributes": [{"Name": "sub", "Mutable": False}, {"Name": "name", "Mutable": True}, *schema]},
            "mfa": {"MfaConfiguration": "OFF"}, "clients": {}, "groups": [], "users": {},
        }
        save()
        out(pool_id)
    elif op == "describe-user-pool":
        described = pool()["describe"]
        if query:
            out([described["Name"], described.get("UserPoolTags", {}).get("Project")])
        out({"UserPool": described})
    elif op == "set-user-pool-mfa-config":
        p = pool()
        if state.get("mfa_sticks", True):
            p["mfa"] = {"MfaConfiguration": one["mfa-configuration"], "SoftwareTokenMfaConfiguration": {"Enabled": True}}
        save()
        out("ON")
    elif op == "get-user-pool-mfa-config":
        out(pool()["mfa"])
    elif op == "update-user-pool":
        pool()["describe"].update(sent)
        save()
        out("")
    elif op == "delete-user-pool":
        if pool()["describe"]["DeletionProtection"] == "ACTIVE":
            error("InvalidParameterException", "deletion protection")
        del pools[one["user-pool-id"]]
        save()
        out("")
    elif op == "create-user-pool-client":
        pool()["clients"]["fakeclientid0000000000001"] = {**sent, "ClientId": "fakeclientid0000000000001"}
        save()
        out("fakeclientid0000000000001")
    elif op == "list-user-pool-clients":
        out(list(pool()["clients"]))
    elif op == "describe-user-pool-client":
        out({"UserPoolClient": pool()["clients"][one["client-id"]]})
    elif op == "create-group":
        pool()["groups"].append(one["group-name"])
        save()
        out("")
    elif op == "list-groups":
        out({"Groups": [{"GroupName": g} for g in pool()["groups"]]})
    elif op == "list-users":
        out(min(1, len(pool()["users"])))
    elif op == "list-users-in-group":
        out([n for n, u in pool()["users"].items() if one["group-name"] in u["groups"]])
    elif op == "admin-get-user":
        u = user()
        out([u["status"], u["attributes"].get("custom:therapist_id"), u["attributes"].get("custom:patient_id")])
    elif op == "admin-list-groups-for-user":
        out(user()["groups"])
    elif op == "admin-create-user":
        pool()["users"][sent["Username"].lower()] = {
            "status": "FORCE_CHANGE_PASSWORD", "groups": [], "totp": False,
            "attributes": {a["Name"]: a["Value"] for a in sent["UserAttributes"]}}
        save()
        out("FORCE_CHANGE_PASSWORD")
    elif op == "admin-add-user-to-group":
        if one["group-name"] not in user()["groups"]:
            user()["groups"].append(one["group-name"])
        save()
    elif op == "admin-set-user-password":
        user()["status"] = "CONFIRMED" if sent["Permanent"] else "FORCE_CHANGE_PASSWORD"
        save()
    elif op == "admin-delete-software-token":
        if not user()["totp"]:
            error("ResourceNotFoundException")
        user()["totp"] = False
        save()
    elif op == "admin-user-global-sign-out":
        user()
    elif op == "admin-delete-user":
        user()
        del pool()["users"][one["username"]]
        save()
    else:
        sys.exit(f"fake aws: unknown operation {op}")
elif service == "iam":
    me = state["iam_user"]
    if op in ("get-role", "list-role-policies", "list-attached-role-policies"):
        if state["role"] is None:
            error("NoSuchEntity")
        out({"get-role": "therabrief-ec2", "list-role-policies": state["role"]["inline"],
             "list-attached-role-policies": state["role"]["attached"]}[op])
    elif op == "get-policy":
        out("v2")
    elif op == "get-policy-version":
        # The effects of the policy's statements, by its name. Anything unknown allows.
        effects = state["policies"].get(one["policy-arn"].split("/")[-1], ["Allow"])
        statements = [{"Effect": e, "Action": "*", "Resource": "*"} for e in effects]
        out({"Statement": statements[0] if len(statements) == 1 else statements})
    elif op == "simulate-principal-policy":
        for action in opts["action-names"]:
            print(f"{action}\t{'allowed' if action in state['role']['allowed'] else 'implicitDeny'}")
        sys.exit(0)
    elif op == "create-user":
        state["iam_user"] = {"name": one["user-name"], "tag": "therabrief", "policies": {}, "attached": [], "groups": [],
                             "login": False, "keys": []}
        save()
        out(one["user-name"])
    elif me is None or me["name"] != one["user-name"]:
        error("NoSuchEntity")
    elif op == "get-user":
        out(me["tag"])
    elif op == "list-user-policies":
        out(list(me["policies"]) or "")
    elif op == "list-attached-user-policies":
        out(me["attached"] or "")
    elif op == "list-groups-for-user":
        out(me["groups"] or "")
    elif op == "get-login-profile":
        out("") if me["login"] else error("NoSuchEntity")
    elif op == "put-user-policy":
        me["policies"][one["policy-name"]] = sent
        save()
    elif op == "get-user-policy":
        out(me["policies"][one["policy-name"]])
    elif op == "delete-user-policy":
        del me["policies"][one["policy-name"]]
        save()
    elif op == "list-access-keys":
        out([k["status"] if "Status" in query else k["id"] for k in me["keys"]] or "")
    elif op == "create-access-key":
        me["keys"].append({"id": os.environ["FAKE_KEY_ID"], "status": "Active"})
        save()
        out([os.environ["FAKE_KEY_ID"], os.environ["FAKE_KEY_SECRET"]])
    elif op == "delete-access-key":
        me["keys"] = [k for k in me["keys"] if k["id"] != one["access-key-id"]]
        save()
    elif op == "delete-user":
        if me["keys"] or me["policies"]:
            error("DeleteConflict")
        state["iam_user"] = None
        save()
    else:
        sys.exit(f"fake aws: unknown operation {op}")
else:
    sys.exit(f"fake aws: unknown service {service} {op}")
