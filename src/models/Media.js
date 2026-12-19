const mongoose = require('mongoose');

const metadataSchema = new mongoose.Schema(
  {
    kind: { type: String, enum: ['video', 'photo', 'document'], default: 'video' },
    mime_type: { type: String, default: '' },
    file_name: { type: String, default: '' },
    file_size: { type: Number, default: 0 },
    uploaded_at: { type: Date, default: Date.now },
  },
  { _id: false }
);

const mediaSchema = new mongoose.Schema(
  {
    // ── Durable origin: the object stored in Backblaze B2 ──────────────────
    b2_key:       { type: String },
    b2_file_id:   { type: String, default: null },
    b2_file_name: { type: String, default: '' },

    // ── Telegram cache: file_id captured after the first successful send ──
    bot_file_ids: { type: mongoose.Schema.Types.Mixed, default: {} },

    metadata:       { type: metadataSchema, default: () => ({}) },
    file_unique_id: { type: String, default: undefined },
    last_seen_at:   { type: Date, default: Date.now },
    capture_key:    { type: String },
  },
  { timestamps: true }
);

mediaSchema.pre('validate', function (next) {
  if (!this.capture_key) {
    if (this.b2_key) this.capture_key = `b2:${this.b2_key}`;
    else if (this.file_unique_id) this.capture_key = `unique:${this.file_unique_id}`;
  }
  next();
});

mediaSchema.index({ capture_key: 1 }, { unique: true, sparse: true });
mediaSchema.index({ b2_key: 1 }, { unique: true, sparse: true });
mediaSchema.index({ file_unique_id: 1 }, { unique: true, sparse: true });
mediaSchema.index({ 'metadata.uploaded_at': -1 });

module.exports = mongoose.model('Media', mediaSchema);
