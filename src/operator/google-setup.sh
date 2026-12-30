#!/bin/bash
# Codeman's operator: lets the vault on your computer read one Google Cloud project, and nothing
# more. Read this file before you run it. `codeman connect google --project <ID>` gives the command
# that downloads it, checks it and runs it in Cloud Shell (https://shell.cloud.google.com), as an
# owner of the project:
#
#   bash codeman-operator.sh <project ID> <public key>
#
# It asks for what is missing. It creates or changes only:
#   - the service account `codeman-operator`, with four read-only roles in the project;
#   - the identity pool `codeman-operator`, with one provider, `vault`, which trusts the public
#     keys uploaded to it. Its identity may act as that account, and as no other;
#   - the APIs that this access needs, which it turns on.
# It never reads or changes the pool, the provider or the account of Codeman's jobs. It takes no
# secret: the key is the public half, and the private one never leaves your computer.
#
# If it stops, run it again: it keeps what exists, and goes on. Another vault runs it with its own
# key, which is added to the others.
set -euo pipefail
# A question of gcloud's would wait unseen, since its output is read here. Without it, it is an error.
export CLOUDSDK_CORE_DISABLE_PROMPTS=1

stop() {
  printf '\nSTOPPED: %s\n' "$1" >&2
  exit 1
}

# Whether a text has a form as a whole. In another locale, a range such as a-z has more letters.
has_form() {
  local LC_ALL=C
  [[ $1 =~ ^($2)$ ]]
}

(($# <= 2)) || stop "This takes the project ID and the public key, and nothing else."
project=${1:-} point=${2:-}
if [[ -z $project ]]; then
  read -r -p "ID of the Google Cloud project: " project || true
fi
has_form "$project" '[a-z][a-z0-9-]{4,28}[a-z0-9]' ||
  stop "That is not the ID of a project. It has 6 to 30 small letters, digits and hyphens."
if [[ -z $point ]]; then
  echo "On your computer, \`codeman connect google --project $project\` shows a command. The key is its last part."
  read -r -p "Public key: " point || true
fi
# The two numbers of the key, in base64url. A private key has only one, and nothing else fits.
has_form "$point" '[A-Za-z0-9_-]{43}[.][A-Za-z0-9_-]{43}' ||
  stop "That is not the vault's public key. Copy it whole, from the end of the command that \`codeman connect google\` shows."

command -v python3 > /dev/null || stop "This script needs python3, which Cloud Shell has."
# Google keeps the key as a JWK. The ID is computed from the numbers, as the vault does.
key=$(python3 -I - "$point" <<'PYTHON'
import base64, hashlib, json, sys

x, y = sys.argv[1].split(".")
point = [base64.urlsafe_b64decode(one + "=") for one in (x, y)]
# The curve P-256: a key with a wrong character is not on it.
prime = 2**256 - 2**224 + 2**192 + 2**96 - 1
b = 0x5AC635D8AA3A93E7B3EBBD55769886BC651D06B0CC53B0F63BCE3C3E27D2604B
if [base64.urlsafe_b64encode(one).decode().rstrip("=") for one in point] != [x, y]:
    sys.exit(1)
h, v = (int.from_bytes(one, "big") for one in point)
if max(h, v) >= prime or (v**2 - h**3 + 3 * h - b) % prime != 0:
    sys.exit(1)
kid = hashlib.sha256(b"\x04" + point[0] + point[1]).hexdigest()[:32]
key = {"kty": "EC", "alg": "ES256", "use": "sig", "kid": kid, "crv": "P-256", "x": x, "y": y}
print(json.dumps(key, separators=(",", ":")))
PYTHON
) || stop "A part of that public key is wrong. Copy it again, from the end of the command that \`codeman connect google\` shows."

pool=codeman-operator provider=vault name=codeman-operator subject=codeman-operator
issuer=https://operator.codeman.invalid
condition="assertion.sub == '$subject'"
account="$name@$project.iam.gserviceaccount.com"
in_pool=(--project="$project" --location=global)
in_provider=("${in_pool[@]}" --workload-identity-pool="$pool")
# Google lets a provider hold this many keys.
most_keys=8

# Google can refuse, for some minutes, the owner of a new project or a new account. Only that
# refusal is tried again.
deadline=$((SECONDS + ${CODEMAN_WAIT:-600}))
patiently() {
  local error
  until error=$("$@" 2>&1 >/dev/null); do
    if [[ $error != *PERMISSION_DENIED* && $error != *"does not have permission"* ]]; then
      printf '%s\n' "$error" >&2
      stop "Google refused a step, for the reason above. Once it is solved, run this script again: it goes on from here."
    fi
    if ((SECONDS >= deadline)); then
      printf '%s\n' "$error" >&2
      stop "Google still does not allow a step, for the reason above. If you are an owner of the project, wait some minutes and run this script again: it goes on from here."
    fi
    echo "  Not allowed yet, which is usual in a new project. Trying again."
    sleep "${CODEMAN_PAUSE:-15}"
  done
}

files=$(mktemp -d)
trap 'rm -rf "$files"' EXIT

# Reads the provider, and stops if it is not one that this script made. Writes the keys that it
# must have in keys.json, and prints whether that is a change: `add` or `same`.
keys_of_provider() {
  gcloud iam workload-identity-pools providers describe "$provider" "${in_provider[@]}" \
    --format=json > "$files/provider.json" || stop "The provider could not be read. Run this script again."
  python3 -I - "$files" "$key" "$issuer" "$condition" "$most_keys" <<'PYTHON'
import json, sys

files, key, issuer, condition, most = sys.argv[1:]
key, most = json.loads(key), int(most)


def stop(message):
    sys.exit("\nSTOPPED: " + message)


with open(files + "/provider.json") as file:
    provider = json.load(file)
if provider.get("state") != "ACTIVE" or provider.get("disabled"):
    stop("The provider `vault` was deleted or disabled, and this script does not undo that. "
         "Restore or enable it in the console, under Workload Identity Pools, then run this again.")
oidc = provider.get("oidc") or {}
if (oidc.get("issuerUri") != issuer or provider.get("attributeCondition") != condition
        or provider.get("attributeMapping") != {"google.subject": "assertion.sub"}):
    stop("The provider `vault` is not as this script makes it, so it was left as it is. "
         "Someone changed it: look at it in the console, under Workload Identity Pools.")
keys = json.loads(oidc.get("jwksJson") or '{"keys": []}')["keys"]
own = [one for one in keys if one.get("kid") == key["kid"]]
if own and own != [key]:
    stop("The provider has another key with the ID of this one, so nothing was changed.")
if not own and len(keys) >= most:
    stop("The provider has %d keys, the most that Google allows: %s. Remove the key of a vault "
         "that is no longer used, then run this again."
         % (len(keys), ", ".join(str(one.get("kid")) for one in keys)))
with open(files + "/keys.json", "w") as file:
    json.dump({"keys": keys if own else keys + [key]}, file)
print("same" if own else "add")
PYTHON
}

echo "Google account: $(gcloud config get-value account 2> /dev/null)"
echo "This lets the operator on your computer read the project $project, as the start of this script says."
read -r -p "Continue? [y/N] " answer
[[ $answer == y || $answer == Y ]] || stop "Nothing was changed."

number=$(gcloud projects describe "$project" --format='value(projectNumber)') ||
  stop "The project $project could not be read. Check its ID, and that this account is an owner of it."
[[ $number =~ ^[0-9]+$ ]] || stop "Google gave no number for the project $project."

echo "1. The APIs"
patiently gcloud services enable iam.googleapis.com sts.googleapis.com \
  iamcredentials.googleapis.com cloudresourcemanager.googleapis.com firestore.googleapis.com \
  firebaserules.googleapis.com --project="$project"

echo "2. The service account"
if ! disabled=$(gcloud iam service-accounts describe "$account" --project="$project" \
  --format='value(disabled)' 2> /dev/null); then
  patiently gcloud iam service-accounts create "$name" --project="$project" \
    --display-name="Codeman operator (read-only)"
elif [[ $disabled == [Tt]rue ]]; then
  stop "The account $account was disabled, and this script does not undo that. Enable it in the console, under Service Accounts, then run this again."
fi
for role in roles/datastore.viewer roles/firebaserules.viewer \
  roles/iam.workloadIdentityPoolViewer roles/browser; do
  patiently gcloud projects add-iam-policy-binding "$project" --role="$role" \
    --member="serviceAccount:$account" --condition=None
done

echo "3. The identity pool"
if ! state=$(gcloud iam workload-identity-pools describe "$pool" "${in_pool[@]}" \
  --format='value(state,disabled)' 2> /dev/null); then
  patiently gcloud iam workload-identity-pools create "$pool" "${in_pool[@]}" \
    --display-name="Codeman operator"
elif [[ ! $state =~ ^ACTIVE([[:space:]]+False)?[[:space:]]*$ ]]; then
  stop "The pool $pool was deleted or disabled, and this script does not undo that. Restore or enable it in the console, under Workload Identity Pools, then run this again."
fi

echo "4. The public key"
if ! gcloud iam workload-identity-pools providers describe "$provider" "${in_provider[@]}" \
  > /dev/null 2>&1; then
  printf '{"keys": [%s]}' "$key" > "$files/keys.json"
  patiently gcloud iam workload-identity-pools providers create-oidc "$provider" \
    "${in_provider[@]}" --display-name="Vaults of the operator" --issuer-uri="$issuer" \
    --attribute-mapping="google.subject=assertion.sub" --attribute-condition="$condition" \
    --jwk-json-path="$files/keys.json"
fi
# An upload replaces every key, so it always has those that were there. It is read again, in case
# another vault's script ran at the same time.
for try in 1 2 3; do
  change=$(keys_of_provider)
  [[ $change == add ]] || break
  ((try < 3)) || stop "The key does not stay in the provider: another change happens at the same time. Run this script again."
  patiently gcloud iam workload-identity-pools providers update-oidc "$provider" \
    "${in_provider[@]}" --jwk-json-path="$files/keys.json"
done

echo "5. The key may act as the service account"
# One identity (principal), never the whole pool (principalSet).
patiently gcloud iam service-accounts add-iam-policy-binding "$account" --project="$project" \
  --role=roles/iam.workloadIdentityUser \
  --member="principal://iam.googleapis.com/projects/$number/locations/global/workloadIdentityPools/$pool/subject/$subject"

echo
echo "Done. Give this number to the operator on your computer:"
echo "PROJECT_NUMBER=$number"
