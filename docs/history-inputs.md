# Checking history inputs on a Mac

Physical device verification is pending. Run the integrated build with an isolated data folder
(`ORBIT_HOME=$(mktemp -d) ORBIT_USAGE=0 pnpm dev`). Record the macOS version, mouse and driver,
trackpad model, gesture setting, and results for each check.

1. Leave macOS settings unchanged. Try a two-finger horizontal swipe over a non-scrolling
   area of the window. With natural scrolling on, moving fingers right goes Back. Orbit
   recognizes sustained horizontal pixel scrolling, so other precision scrolling devices
   may work too. If macOS also sends native three-finger page swipes, test those separately.
2. Enable both inputs in Orbit. Visit three distinct places A, B and C. Press and hold Mouse 4
   at C. Confirm B appears once and releasing stays at B. Press again for A. Two rapid Mouse 5
   presses should return to C via B. Check the driver sends side buttons without remapping them.
3. Swipe right from C to B. Check for a single step after momentum stops. Swipe left to return
   to C. Scroll vertically and horizontally over scrollable content, including at its edges.
   Scrolling and vertical swipes should leave history unchanged.
4. Try both inputs at the ends of history and with a modal dialog open. Confirm no document
   navigation or hidden history changes. Close the dialog and verify the next step.
5. Disable each input separately. Verify the other still works, then restore both preferences
   and the original macOS setting.
