#!/bin/bash
set -eu
here="$(cd "$(dirname "$0")" && pwd)"
app="$1"
mkdir -p "$app/Sources" "$app/Widget" "$app/OrbitMobile.xcodeproj"
cp "$here/project.pbxproj" "$app/OrbitMobile.xcodeproj/"
cp "$here/Widget-Info.plist" "$here/Refresh-Info.plist" "$app/"
cp "$here/OrbitActivity.swift" "$here/Widget/"*.swift "$app/Widget/"
cp "$here/OrbitActivity.swift" "$here/StatusRefresh.swift" "$here/Alerts.swift" "$here/ExploreRead.swift" "$here/ExploreViews.swift" "$app/Sources/"
cp "$here/MobileDictation.swift" "$here/OnDeviceSpeech.swift" "$here/MobilePlayback.swift" "$app/Sources/"
cp "$here/MobileWork.swift" "$here/MobileWorkViews.swift" "$app/Sources/"
