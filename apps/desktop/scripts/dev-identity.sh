#!/usr/bin/env bash
# makes the "Grover Dev" code-signing identity once, in your
# login keychain. `pnpm desktop:dev-app` signs Grover (Dev).app with it, so macOS keeps Full Disk
# Access and Automation across rebuilds (an ad hoc signature changes with every build, and the
# grants with it). Self-signed, valid only on this Mac, for dev builds only; the release is signed
# on the release runner. macOS asks for your login password once, to trust it for code signing.
set -euo pipefail

NAME="Grover Dev"
KEYCHAIN="${HOME}/Library/Keychains/login.keychain-db"

fail() {
  echo "dev-identity: $*" >&2
  exit 1
}

[ "$(uname -s)" = "Darwin" ] || fail "this makes a macOS signing identity; run it on a Mac."
if security find-identity -v -p codesigning | grep -q "\"${NAME}\""; then
  echo "dev-identity: \"${NAME}\" is already there; nothing to do."
  exit 0
fi

# A certificate imported by an earlier run whose trust step was cancelled: trust it, never import
# a second one (two of the same name make codesign refuse an ambiguous identity).
if security find-certificate -c "${NAME}" "${KEYCHAIN}" >/dev/null 2>&1; then
  echo "dev-identity: \"${NAME}\" is in your keychain but not trusted yet; trusting it (macOS asks for your password)…"
  CERT="$(mktemp)"
  trap 'rm -f "${CERT:?}"' EXIT
  security find-certificate -c "${NAME}" -p "${KEYCHAIN}" >"${CERT}"
  security add-trusted-cert -r trustRoot -p codeSign -k "${KEYCHAIN}" "${CERT}" ||
    fail "could not trust it; open Keychain Access, find ${NAME}, and set Code Signing to Always Trust."
  exit 0
fi

TMP="$(mktemp -d)"
trap 'rm -rf "${TMP:?}"' EXIT
PASS="$(/usr/bin/openssl rand -hex 16)"

cat >"${TMP}/cert.cnf" <<EOF
[ req ]
distinguished_name = dn
prompt = no
[ dn ]
CN = ${NAME}
[ ext ]
basicConstraints = critical,CA:false
keyUsage = critical,digitalSignature
extendedKeyUsage = critical,codeSigning
EOF

# macOS's own openssl (LibreSSL): its PKCS#12 file is one `security import` reads.
/usr/bin/openssl req -x509 -newkey rsa:2048 -nodes -days 3650 \
  -config "${TMP}/cert.cnf" -extensions ext \
  -keyout "${TMP}/key.pem" -out "${TMP}/cert.pem" >/dev/null 2>&1 ||
  fail "openssl could not make the certificate."
/usr/bin/openssl pkcs12 -export -inkey "${TMP}/key.pem" -in "${TMP}/cert.pem" \
  -name "${NAME}" -out "${TMP}/id.p12" -passout "pass:${PASS}" ||
  fail "openssl could not pack the identity."

security import "${TMP}/id.p12" -k "${KEYCHAIN}" -P "${PASS}" -T /usr/bin/codesign ||
  fail "could not import it into your login keychain."
echo "dev-identity: trusting \"${NAME}\" for code signing (macOS asks for your password)…"
security add-trusted-cert -r trustRoot -p codeSign -k "${KEYCHAIN}" "${TMP}/cert.pem" ||
  fail "could not trust it. Keychain Access > Certificate Assistant > Create a Certificate… (name ${NAME}, Self Signed Root, Code Signing) makes the same."

if security find-identity -v -p codesigning | grep -q "\"${NAME}\""; then
  echo "dev-identity: done. Run pnpm desktop:dev-app; it signs with \"${NAME}\" from now on."
  echo "dev-identity: the first build asks \"codesign wants to access key\"; enter your password and click Always Allow."
else
  fail "\"${NAME}\" was made but macOS doesn't list it for code signing; see Keychain Access."
fi
