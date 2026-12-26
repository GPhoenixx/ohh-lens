// Merge rules mirror LiveTranscriptState.swift so both clients show the same captions.
export class Transcript {
  finals = [];
  pairs = new Map();
  partial = "";
  segmentId = null;

  get isEmpty() {
    return !this.partial && this.finals.length === 0 && this.pairs.size === 0;
  }

  get captionLines() {
    return [...this.finals, this.partial].filter(Boolean).slice(-2);
  }

  apply(event) {
    if (event.type === "partial") this.applyPartial(event.segment_id, event.text.trim());
    if (event.type === "final") this.applyFinal(event.segment_id, event.text.trim());
    if (event.type === "translation") {
      this.pairs.set(event.translation_id, {
        source: event.source_text.trim(),
        translated: event.translated_text.trim(),
      });
    }
  }

  applyPartial(segmentId, text) {
    if (this.segmentId !== segmentId) {
      this.segmentId = segmentId;
      this.partial = "";
    }
    if (!text) return;
    if (!this.partial || text.startsWith(this.partial)) {
      this.partial = text;
    } else if (!this.partial.endsWith(text)) {
      this.partial = `${this.partial} ${text}`;
    }
  }

  applyFinal(segmentId, text) {
    this.segmentId = segmentId;
    this.partial = "";
    if (text) this.finals.push(text);
  }
}
