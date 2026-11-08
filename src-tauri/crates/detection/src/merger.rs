use std::time::Instant;

use crate::types::{Detection, DetectionSource};

/// Default confidence threshold — detections below this are dropped.
const DEFAULT_CONFIDENCE_THRESHOLD: f64 = 0.45;

/// Default auto-queue threshold — detections above this are auto-queued.
/// Synced from the frontend confidence slider on hydration.
const DEFAULT_AUTO_QUEUE_THRESHOLD: f64 = 0.65;

/// Default cooldown in milliseconds between auto-displayed results.
const DEFAULT_COOLDOWN_MS: u64 = 2500;

/// A detection after merging, with an auto-queue flag.
#[derive(Debug, Clone, PartialEq)]
pub struct MergedDetection {
    pub detection: Detection,
    pub auto_queued: bool,
}

/// Merges results from direct reference detection and semantic search
/// into a single ranked list.
///
/// # Dedup strategy
/// When both direct and semantic detectors match the same verse
/// (same `book_number` + `chapter` + `verse_start`), the direct detection
/// is kept because it has higher trust (confidence >= 0.90).
///
/// # Auto-queue
/// High-confidence **direct** references are marked `auto_queued = true` so
/// the UI can stage them immediately. A cooldown timer prevents flooding the
/// user with too many auto-displayed results.
///
/// Semantic hits are never auto-queued. This mirrors the frontend routing
/// policy (`shouldAutoQueue` in `src/lib/detection/detection-routing.ts`):
/// meaning-matches are panel-only suggestions. Flagging them here used to
/// arm the shared cooldown for results the UI then ignored, which could
/// swallow a real spoken reference arriving right after — and made the
/// transcript log report `auto_q=true` for verses that were never queued.
pub struct DetectionMerger {
    confidence_threshold: f64,
    auto_queue_threshold: f64,
    cooldown_ms: u64,
    last_auto_display: Option<Instant>,
}

impl DetectionMerger {
    pub fn new() -> Self {
        Self {
            confidence_threshold: DEFAULT_CONFIDENCE_THRESHOLD,
            auto_queue_threshold: DEFAULT_AUTO_QUEUE_THRESHOLD,
            cooldown_ms: DEFAULT_COOLDOWN_MS,
            last_auto_display: None,
        }
    }

    /// Merge direct and semantic detections into a ranked list.
    ///
    /// 1. Combine all detections.
    /// 2. Dedup: if direct and semantic found the same verse, keep direct.
    /// 3. Sort by confidence descending.
    /// 4. Drop anything below `confidence_threshold`.
    /// 5. Mark `auto_queued = true` for direct references above
    ///    `auto_queue_threshold` (semantic hits are never auto-queued).
    /// 6. Apply cooldown: if last auto-display was < `cooldown_ms` ago,
    ///    don't auto-queue.
    pub fn merge(
        &mut self,
        direct: Vec<Detection>,
        semantic: Vec<Detection>,
    ) -> Vec<MergedDetection> {
        // 1. Combine
        let mut all: Vec<Detection> = Vec::with_capacity(direct.len() + semantic.len());
        all.extend(direct);

        // 2. Dedup: only add semantic detections whose verse is not already
        //    present from the direct pass.
        for s in semantic {
            let dominated = all.iter().any(|d| {
                matches!(d.source, DetectionSource::DirectReference)
                    && d.verse_ref.book_number == s.verse_ref.book_number
                    && d.verse_ref.chapter == s.verse_ref.chapter
                    && d.verse_ref.verse_start == s.verse_ref.verse_start
            });
            if !dominated {
                all.push(s);
            }
        }

        // 3. Sort by confidence descending
        all.sort_by(|a, b| {
            b.confidence
                .partial_cmp(&a.confidence)
                .unwrap_or(std::cmp::Ordering::Equal)
        });

        // 4. Drop below threshold
        all.retain(|d| d.confidence >= self.confidence_threshold);

        // 5 & 6. Build merged list with auto-queue decisions
        let now = Instant::now();
        let cooldown_ok = match self.last_auto_display {
            #[expect(clippy::cast_possible_truncation, reason = "cooldown millis won't exceed u64")]
            Some(last) => now.duration_since(last).as_millis() as u64 >= self.cooldown_ms,
            None => true,
        };

        let mut results = Vec::with_capacity(all.len());
        for detection in all {
            let auto_queued = matches!(detection.source, DetectionSource::DirectReference)
                && detection.confidence >= self.auto_queue_threshold
                && cooldown_ok;
            if auto_queued {
                self.last_auto_display = Some(now);
            }
            results.push(MergedDetection {
                detection,
                auto_queued,
            });
        }

        results
    }

    /// Clear the shared auto-display cooldown clock.
    ///
    /// Called on transcription start so a mis-fired auto-display from a previous
    /// session can never suppress the first legitimate detection of a new one.
    /// Thresholds are configuration (synced from the UI) and are intentionally
    /// preserved across a reset.
    pub fn reset(&mut self) {
        self.last_auto_display = None;
    }

    /// Update the minimum confidence threshold.
    pub fn set_confidence_threshold(&mut self, threshold: f64) {
        self.confidence_threshold = threshold;
    }

    /// Update the auto-queue threshold.
    pub fn set_auto_queue_threshold(&mut self, threshold: f64) {
        self.auto_queue_threshold = threshold;
    }

    /// Update the cooldown between auto-displayed results.
    pub fn set_cooldown_ms(&mut self, ms: u64) {
        self.cooldown_ms = ms;
    }
}

impl Default for DetectionMerger {
    fn default() -> Self {
        Self::new()
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::types::{DetectionSource, VerseRef};

    fn make_detection(
        book_number: i32,
        book_name: &str,
        chapter: i32,
        verse_start: i32,
        confidence: f64,
        source: DetectionSource,
    ) -> Detection {
        Detection {
            verse_ref: VerseRef {
                book_number,
                book_name: book_name.to_string(),
                chapter,
                verse_start,
                verse_end: None,
            },
            verse_id: None,
            confidence,
            source,
            transcript_snippet: format!("{book_name} {chapter}:{verse_start}"),
            detected_at: 0,
            is_chapter_only: false,
        }
    }

    #[test]
    fn test_merger_dedup_keeps_direct() {
        let mut merger = DetectionMerger::new();

        let direct = vec![make_detection(
            43,
            "John",
            3,
            16,
            0.96,
            DetectionSource::DirectReference,
        )];
        let semantic = vec![make_detection(
            43,
            "John",
            3,
            16,
            0.72,
            DetectionSource::Semantic { similarity: 0.72 },
        )];

        let results = merger.merge(direct, semantic);
        assert_eq!(results.len(), 1);
        assert!(matches!(
            results[0].detection.source,
            DetectionSource::DirectReference
        ));
        assert!((results[0].detection.confidence - 0.96).abs() < f64::EPSILON);
    }

    #[test]
    fn test_merger_keeps_distinct_verses() {
        let mut merger = DetectionMerger::new();

        let direct = vec![make_detection(
            43,
            "John",
            3,
            16,
            0.96,
            DetectionSource::DirectReference,
        )];
        let semantic = vec![make_detection(
            45,
            "Romans",
            8,
            28,
            0.65,
            DetectionSource::Semantic { similarity: 0.65 },
        )];

        let results = merger.merge(direct, semantic);
        assert_eq!(results.len(), 2);
        // Sorted by confidence descending
        assert_eq!(results[0].detection.verse_ref.book_name, "John");
        assert_eq!(results[1].detection.verse_ref.book_name, "Romans");
    }

    #[test]
    fn test_merger_drops_below_threshold() {
        let mut merger = DetectionMerger::new();

        let direct = vec![];
        let semantic = vec![
            make_detection(
                43,
                "John",
                3,
                16,
                0.50,
                DetectionSource::Semantic { similarity: 0.50 },
            ),
            make_detection(
                45,
                "Romans",
                8,
                28,
                0.20, // below 0.35 threshold
                DetectionSource::Semantic { similarity: 0.20 },
            ),
        ];

        let results = merger.merge(direct, semantic);
        assert_eq!(results.len(), 1);
        assert_eq!(results[0].detection.verse_ref.book_name, "John");
    }

    #[test]
    fn test_merger_auto_queue() {
        let mut merger = DetectionMerger::new();

        let direct = vec![make_detection(
            43,
            "John",
            3,
            16,
            0.96,
            DetectionSource::DirectReference,
        )];

        let results = merger.merge(direct, vec![]);
        assert_eq!(results.len(), 1);
        // 0.96 >= 0.65 auto_queue_threshold and no cooldown yet
        assert!(results[0].auto_queued);
    }

    #[test]
    fn test_merger_auto_queue_below_threshold() {
        let mut merger = DetectionMerger::new();

        let semantic = vec![make_detection(
            43,
            "John",
            3,
            16,
            0.50,
            DetectionSource::Semantic { similarity: 0.50 },
        )];

        let results = merger.merge(vec![], semantic);
        assert_eq!(results.len(), 1);
        // 0.50 < 0.65 auto_queue_threshold
        assert!(!results[0].auto_queued);
    }

    /// Semantic hits are panel-only (see the struct docs): even far above the
    /// threshold they are not flagged, and they must not arm the cooldown that
    /// gates the next spoken reference. Regression from a live transcript where
    /// three semantic hits per utterance were flagged `auto_q=true`.
    #[test]
    fn test_merger_semantic_never_auto_queues_or_arms_cooldown() {
        let mut merger = DetectionMerger::new();

        let semantic = vec![
            make_detection(40, "Matthew", 9, 27, 1.0, DetectionSource::Semantic { similarity: 1.0 }),
            make_detection(40, "Matthew", 20, 30, 0.87, DetectionSource::Semantic { similarity: 0.87 }),
        ];
        let first = merger.merge(vec![], semantic);
        assert_eq!(first.len(), 2);
        assert!(first.iter().all(|m| !m.auto_queued));

        let direct = vec![make_detection(41, "Mark", 2, 1, 1.0, DetectionSource::DirectReference)];
        let second = merger.merge(direct, vec![]);
        assert!(second[0].auto_queued, "direct hit must not be blocked by a semantic merge");
    }

    #[test]
    fn test_merger_sort_order() {
        let mut merger = DetectionMerger::new();

        let direct = vec![make_detection(
            43,
            "John",
            3,
            16,
            0.90,
            DetectionSource::DirectReference,
        )];
        let semantic = vec![
            make_detection(
                45,
                "Romans",
                8,
                28,
                0.95,
                DetectionSource::Semantic { similarity: 0.95 },
            ),
            make_detection(
                1,
                "Genesis",
                1,
                1,
                0.60,
                DetectionSource::Semantic { similarity: 0.60 },
            ),
        ];

        let results = merger.merge(direct, semantic);
        assert_eq!(results.len(), 3);
        // Highest confidence first
        assert!((results[0].detection.confidence - 0.95).abs() < f64::EPSILON);
        assert!((results[1].detection.confidence - 0.90).abs() < f64::EPSILON);
        assert!((results[2].detection.confidence - 0.60).abs() < f64::EPSILON);
    }

    #[test]
    fn test_merger_empty_inputs() {
        let mut merger = DetectionMerger::new();
        let results = merger.merge(vec![], vec![]);
        assert!(results.is_empty());
    }

    /// The anti-flood cooldown must coordinate ACROSS detection channels: a
    /// direct auto-queue starts the cooldown, so an immediately-following
    /// semantic detection on the SAME merger must not also auto-queue. This is
    /// the behaviour that the unified merger guarantees — before unification the
    /// direct and semantic paths held independent cooldown clocks and could
    /// auto-queue back-to-back, flooding the operator.
    #[test]
    fn test_merger_cooldown_coordinates_across_channels() {
        let mut merger = DetectionMerger::new();

        // Direct hit auto-queues and arms the cooldown.
        let direct = vec![make_detection(
            43,
            "John",
            3,
            16,
            0.96,
            DetectionSource::DirectReference,
        )];
        let first = merger.merge(direct, vec![]);
        assert_eq!(first.len(), 1);
        assert!(first[0].auto_queued, "direct hit should auto-queue");

        // A distinct, above-threshold semantic hit arriving within the cooldown
        // window must NOT auto-queue, because the same merger already displayed.
        let semantic = vec![make_detection(
            45,
            "Romans",
            8,
            28,
            0.95,
            DetectionSource::Semantic { similarity: 0.95 },
        )];
        let second = merger.merge(vec![], semantic);
        assert_eq!(second.len(), 1);
        assert!(
            !second[0].auto_queued,
            "semantic hit within cooldown must be suppressed by the shared cooldown"
        );
    }
}
