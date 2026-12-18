#if os(iOS)
import ActivityKit

struct OrbitActivity: ActivityAttributes {
    struct ContentState: Codable, Hashable {
        let working: Int
        let needsYou: Int
        let completed: Int
        let failed: Int
    }
}
#endif
