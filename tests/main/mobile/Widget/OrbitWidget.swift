import ActivityKit
import SwiftUI
import WidgetKit

private struct Counts: View {
    let context: ActivityViewContext<OrbitActivity>

    var body: some View {
        let state = context.state
        if context.isStale {
            Label("Open Orbit to refresh", systemImage: "arrow.clockwise").foregroundStyle(.secondary)
        } else {
            HStack(spacing: 14) {
                Text("\(state.working) working")
                Text("\(state.needsYou) need\(state.needsYou == 1 ? "s" : "") you")
                    .foregroundStyle(state.needsYou > 0 ? .orange : .primary)
                Text("\(state.completed) done").foregroundStyle(.secondary)
            }.monospacedDigit().font(.subheadline.weight(.medium)).minimumScaleFactor(0.75)
            if state.failed > 0 {
                Label("\(state.failed) stopped", systemImage: "exclamationmark.circle").foregroundStyle(.orange)
            }
        }
    }
}

@main struct OrbitWidget: Widget {
    var body: some WidgetConfiguration {
        ActivityConfiguration(for: OrbitActivity.self) { context in
            VStack(alignment: .leading, spacing: 8) {
                Label("Orbit", systemImage: "circle.hexagongrid.fill").font(.headline)
                Counts(context: context)
            }.frame(maxWidth: .infinity, alignment: .leading).padding()
        } dynamicIsland: { context in
            DynamicIsland {
                DynamicIslandExpandedRegion(.leading) {
                    Label("Orbit", systemImage: "circle.hexagongrid.fill").font(.headline)
                }
                DynamicIslandExpandedRegion(.bottom) {
                    VStack { Counts(context: context) }.padding(.bottom, 4)
                }
            } compactLeading: {
                Image(systemName: "circle.hexagongrid.fill").foregroundStyle(.cyan)
            } compactTrailing: {
                summary(context)
            } minimal: {
                summary(context)
            }
        }
    }

    @ViewBuilder private func summary(_ context: ActivityViewContext<OrbitActivity>) -> some View {
        if context.isStale { Image(systemName: "arrow.clockwise") }
        else if context.state.needsYou > 0 { Text("\(context.state.needsYou)!").foregroundStyle(.orange) }
        else if context.state.failed > 0 { Image(systemName: "exclamationmark.triangle").foregroundStyle(.orange) }
        else if context.state.working == 0 { Image(systemName: "checkmark").foregroundStyle(.mint) }
        else { Text("\(context.state.working)").monospacedDigit() }
    }
}
