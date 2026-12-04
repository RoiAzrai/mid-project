# Source this file (". scripts/local/env.sh") in every terminal that runs a service locally.
# boto3 and the AWS CLI then talk to moto on this machine, with fake keys, and can never
# reach a real AWS account: no profile, no config or credentials file is read.
# shellcheck shell=bash

export MOTO_PORT="${MOTO_PORT:-5000}"
export AWS_ENDPOINT_URL="http://localhost:${MOTO_PORT}"
export AWS_ACCESS_KEY_ID=test
export AWS_SECRET_ACCESS_KEY=test
export AWS_DEFAULT_REGION=us-east-1
export AWS_CONFIG_FILE=/dev/null
export AWS_SHARED_CREDENTIALS_FILE=/dev/null
unset AWS_PROFILE AWS_SESSION_TOKEN
