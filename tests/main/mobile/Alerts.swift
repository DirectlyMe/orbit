#if os(iOS)
import ActivityKit
import SwiftUI
import UserNotifications

private extension Data {
    var hexToken: String { map { String(format: "%02x", $0) }.joined() }
}

@MainActor final class AlertDelegate: NSObject, UIApplicationDelegate, UNUserNotificationCenterDelegate {
    func application(_ application: UIApplication, didFinishLaunchingWithOptions options: [UIApplication.LaunchOptionsKey: Any]? = nil) -> Bool {
        UNUserNotificationCenter.current().delegate = self
        return true
    }

    func application(_ application: UIApplication, didRegisterForRemoteNotificationsWithDeviceToken token: Data) {
        OrbitAlerts.shared.token = token.hexToken
    }

    func application(_ application: UIApplication, didFailToRegisterForRemoteNotificationsWithError error: Error) {
        OrbitAlerts.shared.note = "Couldn’t register for notifications. Check your connection and try again."
    }

    nonisolated func userNotificationCenter(_ center: UNUserNotificationCenter, didReceive response: UNNotificationResponse) async {
        guard let key = response.notification.request.content.userInfo["orbit"] as? String, key.count == 64 else { return }
        await MainActor.run { OrbitAlerts.shared.destination = key }
    }

    nonisolated func userNotificationCenter(_ center: UNUserNotificationCenter, willPresent notification: UNNotification) async -> UNNotificationPresentationOptions {
        [.banner, .list]
    }
}

@MainActor @Observable final class OrbitAlerts {
    static let shared = OrbitAlerts()
    private struct Summary: Decodable {
        let available: Bool
        let registeredDevice: Bool
        let registeredActivity: Bool
        let failedPush: Bool
        let rejectedDevice: Bool?
        let rejectedActivity: Bool?
    }
    private struct Tokens: Encodable, Equatable {
        let device: String?
        let activity: String?
        var empty: Bool { device == nil && activity == nil }
    }
    private typealias Live = Activity<OrbitActivity>
    #if ORBIT_APNS
    private let signedForPush = true
    #else
    private let signedForPush = false
    #endif
    var token: String? { didSet { refresh = .distantPast } }
    var destination: String?
    var unavailable = false
    var note = ""
    var showing = false { didSet { refresh = .distantPast } }
    private(set) var live = UserDefaults.standard.bool(forKey: "orbitLive") {
        didSet { UserDefaults.standard.set(live, forKey: "orbitLive"); refresh = .distantPast }
    }
    var notify = UserDefaults.standard.bool(forKey: "orbitNotify") {
        didSet { UserDefaults.standard.set(notify, forKey: "orbitNotify"); refresh = .distantPast }
    }
    private(set) var pushAvailable = false
    private var sent: Tokens?
    private var rejectedDevice: String?
    private var rejectedActivity: String?
    private var refresh = Date.distantPast
    private var registering = false
    private var pushLive = false
    private var activityToken: String? { didSet { refresh = .distantPast } }
    private var observer: Task<Void, Never>?
    private var owner: String?
    private var revision = UUID()

    private var pendingRemoval: Bool {
        get { UserDefaults.standard.bool(forKey: "orbitRemoveUpdates") }
        set { UserDefaults.standard.set(newValue, forKey: "orbitRemoveUpdates") }
    }

    func setLive(_ enabled: Bool, device: Device) {
        live = enabled
        note = ""
        if !enabled {
            endActivities()
            stopUpdates(device)
        }
    }

    // End locally immediately. Retry removal after unlocking if the scene
    // is suspended before the Mac acknowledges it. The next foreground
    // poll registers only the remaining opt-in.
    private func stopUpdates(_ device: Device) {
        guard signedForPush else { return }
        revision = UUID()
        sent = nil
        pendingRemoval = true
        Task { await removeUpdates(device) }
    }

    private var changingSubscription = false
    private func removeUpdates(_ device: Device) async {
        guard pendingRemoval && !changingSubscription else { return }
        changingSubscription = true
        defer { changingSubscription = false }
        let attempt = revision
        if let result = try? await device.mobileRead(Request(action: "unsubscribe"), current: { self.revision == attempt }),
           result.status == "ok", attempt == revision {
            pendingRemoval = false
            refresh = .distantPast
        }
    }

    func setNotifications(_ enabled: Bool, device: Device) async {
        guard enabled else {
            notify = false
            stopUpdates(device)
            registering = false
            token = nil
            if signedForPush { UIApplication.shared.unregisterForRemoteNotifications() }
            note = ""
            return
        }
        let attempt = revision
        let allowed = try? await UNUserNotificationCenter.current().requestAuthorization(options: [.alert, .sound])
        guard attempt == revision else { return }
        if allowed == true {
            notify = true
            registering = false
            note = ""
        } else {
            note = "Allow notifications for Orbit in iPhone Settings."
        }
    }

    func reset() {
        revision = UUID()
        if signedForPush && (notify || registering) { UIApplication.shared.unregisterForRemoteNotifications() }
        owner = nil
        rejectedDevice = nil
        rejectedActivity = nil
        pendingRemoval = false
        notify = false
        live = false
        sent = nil
        token = nil
        registering = false
        destination = nil
        note = ""
        pushAvailable = false
        showing = false
        unavailable = false
        endActivities()
    }

    private func endActivities() {
        observer?.cancel()
        observer = nil
        activityToken = nil
        let ids = Set(Live.activities.map(\.id))
        Task { await Self.end(ids) }
    }

    nonisolated private static func end(_ ids: Set<String>) async {
        for activity in Live.activities where ids.contains(activity.id) {
            await activity.end(nil, dismissalPolicy: .immediate)
        }
    }

    private func updateLive(_ state: OrbitActivity.ContentState) async {
        guard live else {
            if observer != nil || !Live.activities.isEmpty { endActivities() }
            return
        }
        guard ActivityAuthorizationInfo().areActivitiesEnabled else {
            note = "Allow Live Activities for Orbit in iPhone Settings."
            live = false
            return
        }
        let content = ActivityContent(state: state, staleDate: Date().addingTimeInterval(pushAvailable ? 360 : 60))
        if let current = Live.activities.first, current.activityState == .active || current.activityState == .stale,
           pushLive == pushAvailable, !pushAvailable || observer != nil {
            await current.update(content)
            return
        }
        endActivities()
        do {
            pushLive = pushAvailable
            let activity = try Live.request(attributes: OrbitActivity(), content: content, pushType: pushLive ? .token : nil)
            if pushLive {
                activityToken = activity.pushToken?.hexToken
                observer = Task {
                    for await data in activity.pushTokenUpdates {
                        if Task.isCancelled { return }
                        activityToken = data.hexToken
                    }
                }
            }
        } catch {
            note = "Couldn’t start the Live Activity. Try turning it on again."
            live = false
        }
    }

    // Called after the authenticated Home poll. A notification can select a
    // current card only after the same Mac resolves the opaque link again.
    func update(_ device: Device) async {
        guard device.online, device.mode == .home, let address = device.credential?.address,
              !device.navigating, !Task.isCancelled else { return }
        if let owner, owner != address { reset() }
        owner = address
        if pendingRemoval {
            await removeUpdates(device)
            return
        }
        guard !changingSubscription else { return }
        guard showing || live || notify || sent != nil || destination != nil || !Live.activities.isEmpty,
              Date() >= refresh || destination != nil else { return }
        refresh = Date().addingTimeInterval(8)
        let attempt = revision
        let link = destination
        do {
            let result = try await device.mobileRead(Request(action: "summary", session: link))
            guard attempt == revision, result.status == "ok", let text = result.explore else {
                if attempt == revision {
                    note = "Update Orbit on your Mac to use alerts."
                    destination = nil
                }
                return
            }
            let data = Data(text.utf8)
            let summary = try JSONDecoder().decode(Summary.self, from: data)
            let state = try JSONDecoder().decode(OrbitActivity.ContentState.self, from: data)
            pushAvailable = signedForPush && summary.available
            if let link, destination == link, !device.navigating, device.pendingStart == nil {
                destination = nil
                if result.session == nil {
                    unavailable = true
                } else if let id = result.session, device.threadID != id {
                    if device.threadID != nil { device.backToHome() }
                    await device.openThread(id, fromSearch: true)
                }
            }
            guard attempt == revision, !Task.isCancelled, device.online else { return }
            if summary.rejectedDevice == true, let previous = sent?.device, previous == token {
                rejectedDevice = previous
                token = nil
                registering = false
            }
            if summary.rejectedActivity == true, let previous = sent?.activity, previous == activityToken {
                rejectedActivity = previous
                endActivities()
            }
            if notify && pushAvailable && token == nil && !registering {
                registering = true
                UIApplication.shared.registerForRemoteNotifications()
            }
            await updateLive(state)
            guard attempt == revision, !Task.isCancelled else { return }
            guard !changingSubscription else { return }
            let tokens = Tokens(device: notify && pushAvailable && token != rejectedDevice ? token : nil,
                                activity: live && pushAvailable && activityToken != rejectedActivity ? activityToken : nil)
            if summary.failedPush { note = "Apple couldn’t deliver an update. Check push settings on the Mac." }
            let desired = tokens.empty ? nil : tokens
            guard desired != sent || (tokens.device != nil) != summary.registeredDevice ||
                  (tokens.activity != nil) != summary.registeredActivity else { return }
            changingSubscription = true
            defer {
                changingSubscription = false
                if pendingRemoval { Task { await self.removeUpdates(device) } }
            }
            let request = tokens.empty ? Request(action: "unsubscribe") :
                Request(action: "subscribe", text: String(decoding: try JSONEncoder().encode(tokens), as: UTF8.self))
            let reply = try await device.mobileRead(request, current: { self.revision == attempt })
            guard attempt == revision else { return }
            if reply.status == "ok" { sent = desired }
            else { note = "Couldn’t enable updates on the Mac." }
        } catch {
            if attempt == revision && !Task.isCancelled { note = "Couldn’t refresh alerts from your Mac." }
        }
    }
}

struct AlertSettings: View {
    @Environment(\.dismiss) private var dismiss
    @Environment(\.orbitTheme) private var theme
    let device: Device
    @Bindable var alerts: OrbitAlerts

    var body: some View {
        let canChangeAlerts = alerts.pushAvailable || alerts.notify
        NavigationStack {
            Form {
                Section {
                    Toggle(isOn: Binding(get: { alerts.live }, set: { alerts.setLive($0, device: device) })) {
                        Label("Live Activity", systemImage: "waveform").foregroundStyle(theme.primary)
                    }
                    .listRowBackground(theme.surface)
                } footer: {
                    Text(alerts.pushAvailable ? "Show session counts on your Lock Screen and Dynamic Island." :
                         "Show counts from your last visit on the Lock Screen and Dynamic Island. Open Orbit to refresh them.")
                        .foregroundStyle(theme.secondary)
                }
                Section {
                    Toggle(isOn: Binding(get: { alerts.notify }, set: { enabled in
                        Task { await alerts.setNotifications(enabled, device: device) }
                    })) {
                        Label("Session alerts", systemImage: "bell")
                            .foregroundStyle(canChangeAlerts ? theme.primary : theme.secondary)
                    }
                    .disabled(!canChangeAlerts)
                    .listRowBackground(theme.surface)
                } footer: {
                    Text(alerts.pushAvailable ? "Get notified when sessions finish, stop unexpectedly or need you. Tap an alert to open the session. Only counts and generic alerts go through Apple." :
                         "Background alerts require a push-enabled build, session controls and Apple Push Notifications configured on the Mac.")
                        .foregroundStyle(theme.secondary)
                }
                if !alerts.note.isEmpty {
                    Text(alerts.note).foregroundStyle(theme.warning).listRowBackground(theme.surface)
                }
            }
            .scrollContentBackground(.hidden)
            .background(theme.canvas)
            .navigationTitle("Updates").navigationBarTitleDisplayMode(.inline)
            .toolbar { Button("Done") { dismiss() } }
        }
        .tint(theme.accent)
        .preferredColorScheme(theme.scheme)
    }
}
#endif
