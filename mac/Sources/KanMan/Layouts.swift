import SwiftUI

/// Cards of different heights in equal columns: each goes to the shortest column so far, so a tall
/// card leaves no hole under its neighbours (LazyVGrid makes every row as tall as its tallest card).
struct ColumnsLayout: Layout {
    var minColumn: CGFloat = 380
    var spacing: CGFloat = 12

    private func arrange(_ subviews: Subviews, width: CGFloat) -> (frames: [CGRect], height: CGFloat) {
        guard !subviews.isEmpty else { return ([], 0) }
        let count = max(1, Int((width + spacing) / (minColumn + spacing)))
        let column = max(0, (width - CGFloat(count - 1) * spacing) / CGFloat(count))
        var bottoms = [CGFloat](repeating: 0, count: count)
        let frames = subviews.map { view -> CGRect in
            // The leftmost of the shortest, near enough: a point or two of text height must not send a card right.
            let shortest = bottoms.min()!
            let c = bottoms.firstIndex { $0 <= shortest + 8 }!
            let h = view.sizeThatFits(ProposedViewSize(width: column, height: nil)).height
            let frame = CGRect(x: CGFloat(c) * (column + spacing), y: bottoms[c], width: column, height: h)
            bottoms[c] += h + spacing
            return frame
        }
        return (frames, bottoms.max()! - spacing)
    }

    func sizeThatFits(proposal: ProposedViewSize, subviews: Subviews, cache: inout ()) -> CGSize {
        let width = proposal.replacingUnspecifiedDimensions(by: CGSize(width: minColumn, height: 0)).width
        return CGSize(width: width, height: arrange(subviews, width: width).height)
    }

    func placeSubviews(in bounds: CGRect, proposal: ProposedViewSize, subviews: Subviews, cache: inout ()) {
        for (view, f) in zip(subviews, arrange(subviews, width: bounds.width).frames) {
            view.place(at: CGPoint(x: bounds.minX + f.minX, y: bounds.minY + f.minY),
                       proposal: ProposedViewSize(width: f.width, height: f.height))
        }
    }
}

/// Items side by side at their own width, wrapping like words.
struct FlowLayout: Layout {
    var spacing: CGFloat = 8

    private func arrange(_ subviews: Subviews, width: CGFloat) -> (frames: [CGRect], size: CGSize) {
        var rows: [[CGRect]] = [[]]
        var x: CGFloat = 0, y: CGFloat = 0, line: CGFloat = 0, widest: CGFloat = 0
        for view in subviews {
            let ideal = view.sizeThatFits(.unspecified)
            let w = min(ideal.width, width)
            if x > 0 && x + w > width { y += line + spacing; x = 0; line = 0; rows.append([]) }
            rows[rows.count - 1].append(CGRect(x: x, y: y, width: w, height: ideal.height))
            line = max(line, ideal.height)
            widest = max(widest, x + w)
            x += w + spacing
        }
        // Centre each item on its line: a heading sits level with the chips after it.
        let frames = rows.flatMap { row -> [CGRect] in
            let h = row.map(\.height).max() ?? 0
            return row.map { $0.offsetBy(dx: 0, dy: (h - $0.height) / 2) }
        }
        return (frames, CGSize(width: widest, height: y + line))
    }

    func sizeThatFits(proposal: ProposedViewSize, subviews: Subviews, cache: inout ()) -> CGSize {
        arrange(subviews, width: proposal.width ?? .infinity).size
    }

    func placeSubviews(in bounds: CGRect, proposal: ProposedViewSize, subviews: Subviews, cache: inout ()) {
        for (view, f) in zip(subviews, arrange(subviews, width: bounds.width).frames) {
            view.place(at: CGPoint(x: bounds.minX + f.minX, y: bounds.minY + f.minY),
                       proposal: ProposedViewSize(width: f.width, height: f.height))
        }
    }
}
