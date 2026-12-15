#!/bin/bash
# Builds the Android app (APK) with the Android SDK's own tools: no Gradle, nothing downloaded.
#
#   APP_URL=https://your-domain.com ./build.sh
#
# APP_URL is the address of the Shop Caller server the app opens. Output: build/ShopCaller.apk
set -euo pipefail
cd "$(dirname "$0")"

APP_URL="${APP_URL:?Set APP_URL, e.g. APP_URL=https://your-domain.com ./build.sh}"
SDK="${ANDROID_HOME:-$HOME/Library/Android/sdk}"
BT="$SDK/build-tools/$(ls "$SDK/build-tools" | sort -V | tail -1)"
JAR="$SDK/platforms/$(ls "$SDK/platforms" | grep -E '^android-[0-9]+$' | sort -V | tail -1)/android.jar"
OUT=build
rm -rf "$OUT" && mkdir -p "$OUT/gen" "$OUT/classes" "$OUT/res"

# Server address goes in as a resource, so the Java code never changes.
mkdir -p "$OUT/values"
cat > "$OUT/values/strings.xml" <<XML
<?xml version="1.0" encoding="utf-8"?>
<resources>
    <string name="app_name">Shop Caller</string>
    <string name="app_url" translatable="false">${APP_URL%/}/login.html</string>
</resources>
XML

echo "1/5 resources"
"$BT/aapt2" compile --dir res -o "$OUT/res/res.zip"
"$BT/aapt2" compile "$OUT/values/strings.xml" -o "$OUT/res/"
"$BT/aapt2" link -o "$OUT/unsigned.apk" -I "$JAR" --manifest AndroidManifest.xml \
  --java "$OUT/gen" "$OUT/res/res.zip" "$OUT"/res/*.flat

echo "2/5 compile"
javac -source 17 -target 17 -Xlint:-options -encoding UTF-8 -classpath "$JAR" -d "$OUT/classes" \
  $(find src "$OUT/gen" -name '*.java')

echo "3/5 dex"
"$BT/d8" --min-api 26 --lib "$JAR" --output "$OUT" $(find "$OUT/classes" -name '*.class')
(cd "$OUT" && zip -q -j unsigned.apk classes.dex)

echo "4/5 align"
"$BT/zipalign" -f -p 4 "$OUT/unsigned.apk" "$OUT/aligned.apk"

echo "5/5 sign"
# One signing key for every version: keep release.keystore safe, an app update must be signed with it.
if [ ! -f release.keystore ]; then
  PASS=$(openssl rand -hex 16)
  keytool -genkeypair -keystore release.keystore -alias shopcaller -keyalg RSA -keysize 2048 -validity 10000 \
    -storepass "$PASS" -keypass "$PASS" -dname "CN=Shop Caller" >/dev/null 2>&1
  echo "$PASS" > release.keystore.pass
  chmod 600 release.keystore release.keystore.pass
  echo "   created signing key: android/release.keystore (back it up with release.keystore.pass)"
fi
"$BT/apksigner" sign --ks release.keystore --ks-key-alias shopcaller \
  --ks-pass "file:release.keystore.pass" --out "$OUT/ShopCaller.apk" "$OUT/aligned.apk"
"$BT/apksigner" verify "$OUT/ShopCaller.apk"
echo "Built $OUT/ShopCaller.apk -> opens $APP_URL ($(du -h "$OUT/ShopCaller.apk" | cut -f1))"
