#!/bin/bash
# Codeman's operator: lets the vault on your computer read one Google Cloud project, and nothing
# more. Read this file before you run it. `codeman connect google --project <ID>` gives the command
# that downloads it, checks it and runs it in Cloud Shell (https://shell.cloud.google.com), as an
# owner of the project:
#
#   bash codeman-operator.sh <project ID> <public key>
#
# Two other commands of `codeman connect google` take away public keys that a vault gave up. The
# first adds the key that replaces them, and asks before it removes them. The second only removes:
#
#   bash codeman-operator.sh <project ID> <public key> --remove <key ID>...
#   bash codeman-operator.sh <project ID> --remove <key ID>...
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
# key, which is added to the others. A key goes away only when its ID comes after `--remove`. The
# pool, the provider and the account always stay.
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

project=${1:-} point="" removes_only=no
# The IDs of the keys to remove.
old=()
(($# == 0)) || shift
if [[ ${1:-} == --remove ]]; then
  removes_only=yes
elif (($# > 0)); then
  point=$1
  shift
fi
if (($# > 0)); then
  [[ $1 == --remove ]] || stop "This takes the project ID, the public key and \`--remove\` with IDs of keys, and nothing else."
  shift
  (($# > 0)) || stop "The IDs of the keys to remove are missing, after \`--remove\`."
  old=("$@")
  for one in "${old[@]}"; do
    has_form "$one" '[0-9a-f]{32}' ||
      stop "That is not the ID of a key. It has 32 characters, each a digit or a letter from a to f. Copy the whole command again."
  done
fi
if [[ -z $project ]]; then
  read -r -p "ID of the Google Cloud project: " project || true
fi
has_form "$project" '[a-z][a-z0-9-]{4,28}[a-z0-9]' ||
  stop "That is not the ID of a project. It has 6 to 30 small letters, digits and hyphens."
command -v python3 > /dev/null || stop "This script needs python3, which Cloud Shell has."
# Empty when keys are only removed.
key=""
if [[ $removes_only == no ]]; then
  if [[ -z $point ]]; then
    echo "On your computer, \`codeman connect google --project $project\` shows a command. The key follows the project ID there."
    read -r -p "Public key: " point || true
  fi
  # The two numbers of the key, in base64url. A private key has only one, and nothing else fits.
  has_form "$point" '[A-Za-z0-9_-]{43}[.][A-Za-z0-9_-]{43}' ||
    stop "That is not the vault's public key. Copy it whole, from the command that \`codeman connect google\` shows."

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
  ) || stop "A part of that public key is wrong. Copy it again, from the command that \`codeman connect google\` shows."
  for one in ${old[@]+"${old[@]}"}; do
    [[ $key != *"\"$one\""* ]] || stop "The key to add is among those to remove. Copy the whole command again."
  done
fi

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
start_waiting() {
  deadline=$((SECONDS + ${CODEMAN_WAIT:-600}))
}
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

# Reads the provider, and stops if it is not one that this script made. It takes the key that the
# provider must have, or nothing, then the IDs of those that it must not have. Writes in keys.json
# what to upload, and in found the IDs that are there to remove. Prints `same` when nothing has to
# change, `last` when no key would be left, and `change` otherwise.
keys_of_provider() {
  local wanted=$1
  shift
  gcloud iam workload-identity-pools providers describe "$provider" "${in_provider[@]}" \
    --format=json > "$files/provider.json" || stop "The provider could not be read. Run this script again."
  python3 -I - "$files" "$wanted" "$issuer" "$condition" "$most_keys" "$@" <<'PYTHON'
import json, sys

files, key, issuer, condition, most, *old = sys.argv[1:]
key, most = json.loads(key) if key else None, int(most)


def stop(message):
    sys.exit("\nSTOPPED: " + message)


with open(files + "/provider.json") as file:
    provider = json.load(file)
if provider.get("state") != "ACTIVE" or provider.get("disabled"):
    stop("The provider `vault` was deleted or disabled, and this script does not undo that. "
         + ("Restore or enable it in the console, under Workload Identity Pools, then run this again."
            if key else
            "Google accepts no key there now, and nothing was changed. If you restore or enable it, "
            "run this again."))
oidc = provider.get("oidc") or {}
if (oidc.get("issuerUri") != issuer or provider.get("attributeCondition") != condition
        or provider.get("attributeMapping") != {"google.subject": "assertion.sub"}):
    stop("The provider `vault` is not as this script makes it, so it was left as it is. "
         "Someone changed it: look at it in the console, under Workload Identity Pools.")
# Without uploaded keys, Google may leave the field out.
keys = json.loads(oidc.get("jwksJson") or "{}").get("keys") or []
stay = [one for one in keys if one.get("kid") not in old]
found = [one["kid"] for one in keys if one.get("kid") in old]
own = [one for one in stay if key and one.get("kid") == key["kid"]]
if own and own != [key]:
    stop("The provider has another key with the ID of this one, so nothing was changed.")
is_missing = key and not own
if is_missing and len(stay) >= most:
    stop("The provider has %d keys, the most that Google allows: %s. Remove the key of a vault "
         "that is no longer used, then run this again."
         % (len(stay), ", ".join(str(one.get("kid")) for one in stay)))
if is_missing:
    stay.append(key)
with open(files + "/keys.json", "w") as file:
    # To end every uploaded key, Google takes an empty file, and not an empty list.
    file.write(json.dumps({"keys": stay}) if stay else "")
with open(files + "/found", "w") as file:
    file.write("".join("  %s\n" % one for one in found))
print("same" if not is_missing and not found else "change" if stay else "last")
PYTHON
}

# Uploads what `keys_of_provider` says, with the same arguments. An upload replaces every key, so it
# always has the others that were there. The provider is read again, in case another vault's script
# ran at the same time.
settle_keys() {
  local try change
  for try in 1 2 3; do
    change=$(keys_of_provider "$@")
    [[ $change != same ]] || return 0
    ((try < 3)) || stop "The keys do not stay as they were uploaded: another change happens at the same time. Run this script again."
    if [[ $change == last ]]; then
      # Google then goes back to asking the issuer for keys: an address that nobody can register.
      patiently gcloud iam workload-identity-pools providers update-oidc "$provider" \
        "${in_provider[@]}" --jwk-json-path="$files/keys.json" --issuer-uri="$issuer"
    else
      patiently gcloud iam workload-identity-pools providers update-oidc "$provider" \
        "${in_provider[@]}" --jwk-json-path="$files/keys.json"
    fi
  done
}

remove_only() {
  local error answer change
  if ! error=$(gcloud iam workload-identity-pools providers describe "$provider" \
    "${in_provider[@]}" --format=json 2>&1 > /dev/null); then
    if [[ $error == *NOT_FOUND* ]]; then
      echo "The project $project has no identity provider of the operator, so Google accepts no key there."
      echo "Done. There was nothing to remove."
      return 0
    fi
    printf '%s\n' "$error" >&2
    stop "The provider could not be read, for the reason above. Check that this account is an owner of the project $project."
  fi
  change=$(keys_of_provider "" "${old[@]}")
  if [[ $change == same ]]; then
    echo "Google already refuses these keys in the project $project:"
    printf '  %s\n' "${old[@]}"
    echo "Done. There was nothing to remove."
    return 0
  fi
  echo "This removes from the project $project these public keys, which a vault gave up:"
  cat "$files/found"
  if [[ $change == last ]]; then
    echo "No other key is left, so Google then accepts none. \`codeman connect google\` can add one later."
  else
    echo "The keys of other vaults stay."
  fi
  echo "It changes nothing else. A removed key cannot be put back."
  read -r -p "Continue? [y/N] " answer || true
  [[ $answer == y || $answer == Y ]] || stop "Nothing was changed."
  start_waiting
  settle_keys "" "${old[@]}"
  echo
  echo "Done. Google no longer accepts them. An access that they already gave lasts up to an hour."
}

echo "Google account: $(gcloud config get-value account 2> /dev/null)"
if [[ $removes_only == yes ]]; then
  remove_only
  exit 0
fi
echo "This lets the operator on your computer read the project $project, as the start of this script says."
read -r -p "Continue? [y/N] " answer
[[ $answer == y || $answer == Y ]] || stop "Nothing was changed."
start_waiting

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
# The keys to remove stay for now, since the vault may still use one.
settle_keys "$key"

echo "5. The key may act as the service account"
# One identity (principal), never the whole pool (principalSet).
patiently gcloud iam service-accounts add-iam-policy-binding "$account" --project="$project" \
  --role=roles/iam.workloadIdentityUser \
  --member="principal://iam.googleapis.com/projects/$number/locations/global/workloadIdentityPools/$pool/subject/$subject"

echo
if ((${#old[@]} == 0)); then
  echo "Done. Give this number to the operator on your computer:"
  echo "PROJECT_NUMBER=$number"
  exit 0
fi
echo "The new key is ready. Give this number to the operator on your computer:"
echo "PROJECT_NUMBER=$number"

echo
echo "6. The key that it replaces"
keys_of_provider "$key" "${old[@]}" > /dev/null
if [[ ! -s $files/found ]]; then
  echo "Done. Google already refuses it, so there was nothing to remove."
  exit 0
fi
cat "$files/found"
echo "The operator uses it until you give the number above. Removing it before that cuts the operator's access."
echo "So first wait until your computer says that Google Cloud is connected. Then answer y here."
read -r -p "Is it connected, and may this key be removed? [y/N] " answer || true
if [[ $answer != y && $answer != Y ]]; then
  echo
  echo "Done. That key stays, and still works. Once connected, the operator gives a command that removes it."
  exit 0
fi
start_waiting
settle_keys "$key" "${old[@]}"
echo
echo "Done. Google no longer accepts it. An access that it already gave lasts up to an hour."
