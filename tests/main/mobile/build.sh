#!/bin/bash
# Use a throwaway, checksum-verified copy of the pinned upstream package.
set -eu
here="$(cd "$(dirname "$0")" && pwd)"
out="${1:?Pass an absolute temporary build directory}"
mkdir -p "$out/include"
cd "$out"
case "$out" in /*)  ;; *) echo "Build directory must be absolute" >&2; exit 1 ;; esac
src="$(go mod download -json github.com/tailscale/tailcat@v0.8.0 | node -p 'JSON.parse(require("fs").readFileSync(0,"utf8")).Dir')"
if [ ! -d tc ]; then
  cp -R "$src" tc
  chmod -R u+w tc
  chmod +x tc/swift/script/clangwrap-ios.sh
fi
cd tc
cp cmd/libtailcat/tailcat.h swift/include/module.modulemap "$out/include/"
export CGO_ENABLED=1
tags="$(cat build-tags.txt)"
CGO_CFLAGS=-mmacosx-version-min=14.0 CGO_LDFLAGS=-mmacosx-version-min=14.0 MACOSX_DEPLOYMENT_TARGET=14.0 go build -buildmode=c-archive -tags "$tags" -ldflags "-s -w" -o "$out/mac.a" ./cmd/libtailcat
mkdir -p "$out/transport"
cp "$here/transport_test.go" "$here/../../../native/mobile/gateway.go" "$out/transport/"
go test -c -tags ts_omit_portmapper,ts_omit_captiveportal -o "$out/gateway" "$out"/transport/*.go
xcrun swiftc -target arm64-apple-macos14 -swift-version 6 -parse-as-library "$here/Alerts.swift" "$here/SmartAlertsTests.swift" -o "$out/smart-alert-tests"
"$out/smart-alert-tests"
node "$here/themes.mjs" "$out/BuiltIns.swift"
common=("$here/Theme.swift" "$out/BuiltIns.swift" -swift-version 6 -parse-as-library -I "$out/include" swift/Sources/TailcatKit/*.swift "$here/Phone.swift" -framework CoreFoundation -framework Security -lresolv)
xcrun swiftc -target arm64-apple-macos14 "${common[@]}" "$out/mac.a" "$here/Driver.swift" -o "$out/phone"
xcrun swiftc -target arm64-apple-macos14 "${common[@]}" "$here/AttachmentComposer.swift" \
  "$here/MobileDictation.swift" "$here/MobileDictationTests.swift" "$out/mac.a" -o "$out/dictation-tests"
"$out/dictation-tests"
xcrun swiftc -target arm64-apple-macos14 "${common[@]}" "$here/MobilePlayback.swift" \
  "$here/MobilePlaybackTests.swift" "$out/mac.a" -o "$out/playback-tests"
"$out/playback-tests"
make -s -C swift ios
xcrun swiftc -target arm64-apple-macos14 -swift-version 6 -parse-as-library \
  "$here/TranscriptLayout.swift" "$here/TranscriptTests.swift" -o "$out/transcript-tests"
"$out/transcript-tests"
common+=("$here/MobilePlayback.swift" "$here/Conversation.swift" "$here/AttachmentComposer.swift" "$here/Transcript.swift")
xcrun swiftc -target arm64-apple-macos14 "${common[@]}" -D COMPANION "$here/Device.swift" "$here/Demo.swift" "$out/mac.a" -o "$out/companion"
xcrun swiftc -target arm64-apple-macos14 "${common[@]}" -D COMPANION "$here/Device.swift" "$here/MobileViews.swift" "$here/ReceiptTests.swift" "$out/mac.a" -o "$out/receipt-tests"
"$out/receipt-tests"
xcrun swiftc -target arm64-apple-macos14 "${common[@]}" -D COMPANION "$here/Device.swift" "$here/ControlsTests.swift" "$out/mac.a" -o "$out/control-tests"
"$out/control-tests"
xcrun swiftc -target arm64-apple-macos14 "${common[@]}" -D COMPANION -D EXPLORE_TESTS "$here/Device.swift" "$here/ExploreRead.swift" "$here/ExploreReadTests.swift" "$out/mac.a" -o "$out/explore-tests"
"$out/explore-tests"
xcrun swiftc -target arm64-apple-macos14 "${common[@]}" "$here/Device.swift" "$out/mac.a" -o "$out/device"
xcrun swiftc -target arm64-apple-macos14 -swift-version 6 -parse-as-library "$here/../../../native/mobile/Pairing.swift" -o "$out/pairing"
app="$out/iPhone"
mkdir -p "$app/Sources" "$app/OrbitMobile.xcodeproj"
bash "$here/stage.sh" "$app"
cp "$out/BuiltIns.swift" "$here"/{Theme,Device,Conversation,Phone,MobileViews,AttachmentComposer,Transcript,TranscriptLayout}.swift swift/Sources/TailcatKit/*.swift "$app/Sources/"
cp -R "$here/Assets.xcassets" "$app/Sources/"
cp -R "$out/include" "$app/"
cp swift/build/libtailcat_ios.a LICENSE "$app/"
xcodebuild -project "$app/OrbitMobile.xcodeproj" -scheme OrbitMobile -destination 'generic/platform=iOS' \
  -derivedDataPath "$out/DerivedData" CODE_SIGNING_ALLOWED=NO build
