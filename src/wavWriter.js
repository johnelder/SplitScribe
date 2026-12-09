const fs = require('fs');
const path = require('path');

const WAV_HEADER_SIZE = 44;

function buildWavHeader({ sampleRate, channels, bitsPerSample, dataByteLength }) {
  const buffer = Buffer.alloc(WAV_HEADER_SIZE);
  const byteRate = sampleRate * channels * (bitsPerSample / 8);
  const blockAlign = channels * (bitsPerSample / 8);

  buffer.write('RIFF', 0, 'ascii');
  buffer.writeUInt32LE(36 + dataByteLength, 4);
  buffer.write('WAVE', 8, 'ascii');

  buffer.write('fmt ', 12, 'ascii');
  buffer.writeUInt32LE(16, 16); // PCM subchunk size
  buffer.writeUInt16LE(1, 20); // PCM format
  buffer.writeUInt16LE(channels, 22);
  buffer.writeUInt32LE(sampleRate, 24);
  buffer.writeUInt32LE(byteRate, 28);
  buffer.writeUInt16LE(blockAlign, 32);
  buffer.writeUInt16LE(bitsPerSample, 34);

  buffer.write('data', 36, 'ascii');
  buffer.writeUInt32LE(dataByteLength, 40);

  return buffer;
}

class WavFileWriter {
  constructor(filePath, { sampleRate = 44100, channels = 2, bitsPerSample = 16 } = {}) {
    this.filePath = filePath;
    this.filename = path.basename(filePath);
    this.sampleRate = sampleRate;
    this.channels = channels;
    this.bitsPerSample = bitsPerSample;
    this.byteRate = sampleRate * channels * (bitsPerSample / 8);
    this.pcmBytesWritten = 0;
    this.openedAt = Date.now();
    this.closed = false;

    fs.mkdirSync(path.dirname(filePath), { recursive: true });
    this.fd = fs.openSync(filePath, 'w');

    // Reserve placeholder 44-byte RIFF/WAVE header
    const placeholderHeader = buildWavHeader({
      sampleRate: this.sampleRate,
      channels: this.channels,
      bitsPerSample: this.bitsPerSample,
      dataByteLength: 0,
    });
    fs.writeSync(this.fd, placeholderHeader, 0, WAV_HEADER_SIZE, 0);
  }

  get bytesWritten() {
    return WAV_HEADER_SIZE + this.pcmBytesWritten;
  }

  get durationMs() {
    if (this.byteRate === 0) return 0;
    return Math.round((this.pcmBytesWritten / this.byteRate) * 1000);
  }

  write(pcmBuffer) {
    if (this.closed || !pcmBuffer || pcmBuffer.length === 0) return 0;
    const position = WAV_HEADER_SIZE + this.pcmBytesWritten;
    fs.writeSync(this.fd, pcmBuffer, 0, pcmBuffer.length, position);
    this.pcmBytesWritten += pcmBuffer.length;
    return pcmBuffer.length;
  }

  close() {
    if (this.closed) {
      return this.getMetadata();
    }

    const finalHeader = buildWavHeader({
      sampleRate: this.sampleRate,
      channels: this.channels,
      bitsPerSample: this.bitsPerSample,
      dataByteLength: this.pcmBytesWritten,
    });
    fs.writeSync(this.fd, finalHeader, 0, WAV_HEADER_SIZE, 0);
    fs.closeSync(this.fd);
    this.closed = true;
    this.closedAt = Date.now();

    return this.getMetadata();
  }

  getMetadata() {
    return {
      filePath: this.filePath,
      filename: this.filename,
      bytes: this.bytesWritten,
      pcmBytes: this.pcmBytesWritten,
      durationMs: this.durationMs,
      sampleRate: this.sampleRate,
      channels: this.channels,
      bitsPerSample: this.bitsPerSample,
      openedAt: this.openedAt,
      closedAt: this.closedAt || null,
    };
  }
}

module.exports = {
  WavFileWriter,
  WAV_HEADER_SIZE,
  buildWavHeader,
};
