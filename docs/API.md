# API Reference

[English](API.md) | [Русский](API_RU.md)

## FileTransportOptions

Interface for transport configuration options.

### Properties

| Property | Type | Default | Description |
|----------|------|---------|-------------|
| `logDirectory` | `string` | required | Path to log directory |
| `filename` | `string` | `'log'` | Base filename for logs (without extension) |
| `retentionDays` | `number` | `7` | Number of days to retain logs |
| `bufferSize` | `number` | `100` | Buffer size for batch log writing |
| `flushInterval` | `number` | `1000` | Time in ms from the first queued record until a flush starts. A full buffer flushes earlier. Records arriving during a write wait for it to finish. |
| `level` | `'fatal' \| 'error' \| 'warn' \| 'info' \| 'debug' \| 'trace' \| 'silent'` | `'info'` | Minimum log level to write |
| `archiveFormat` | `'zip' \| 'gzip' \| 'tar' \| 'none'` | `'zip'` | Archive format for old logs |
| `compressionLevel` | `number` | `6` | Integer compression level for ZIP and GZIP (0-9). The value `-1` selects the zlib default. TAR ignores this option. |
| `archiveDirectory` | `string` | same as `logDirectory` | Directory for storing archives |
| `cleanupOnRotation` | `boolean` | `true` | Clean up old files on rotation |
| `archiveOnRotation` | `boolean` | `false` | Archive the closed segment on size rotation and older logs on date rotation, before cleanup |
| `maxFileSizeMB` | `number` | disabled | Rotate current day file when size limit is reached (since `2.1.0`) |
| `maxFiles` | `number` | disabled | Maximum managed files per directory (since `2.1.0`) |
| `maxTotalSizeMB` | `number` | disabled | Combined budget in MiB for this base name across both directories |

### Disk usage

With `maxTotalSizeMB: 1024`, the transport targets 1 GiB of managed files. Cleanup first removes expired files, then applies `maxFiles` per directory and finally removes the oldest closed files by date, segment number and name until the combined size fits. The calculation uses actual file sizes after compression. Each directory is counted once.

Cleanup runs at startup. With `cleanupOnRotation: true` (default), it also runs after rotation, at close and as a batch crosses the remaining budget while older files exist. A batch or compression can temporarily exceed the budget. The active log counts toward the total and is always kept, even if it exceeds the budget by itself. Use `maxFileSizeMB` to rotate that file.

If cleanup fails in one directory, the transport still applies `retentionDays` and `maxFiles` in the other directory when it can verify that the two are distinct. It defers global eviction until it can check both directories and file sizes. With `maxTotalSizeMB` set and `cleanupOnRotation: true`, the transport retries an incomplete check once per successfully written batch, even when size rotation is off. After recovery it uses the remaining budget to avoid scanning on every write.

## Main Functions

### `fileTransport(options: FileTransportOptions)`

To run in a worker, pass `target: 'pino-file-logger-transport'` to `pino.transport()`. For direct use in the current thread, load the factory with either module system.

TypeScript projects need `@types/node` for the stream types returned by the factory.

```js
// ES modules
import fileTransport from 'pino-file-logger-transport';
```

```js
// CommonJS
const fileTransport = require('pino-file-logger-transport').default;
```

When shutting down explicitly, register a listener for `close` before calling `transport.end()`. Wait for `close` to include the final batch and any archive work. In a short-lived script that relies on the Pino worker to keep Node running, call `transport.ref()` after the worker emits `ready` and before ending it.

**Parameters:**
- `options`: Configuration object `FileTransportOptions`

**Returns:**
- `Writable` stream that can be used as a transport for Pino

When `archiveOnRotation` is enabled, compression completes before the next batch is written. With separate directories, `maxFiles` applies independently to each after archiving. By default, closing the transport also archives old logs and reapplies the count limit. Disable compression with `archiveFormat: 'none'`.

### Record fidelity

The level filter uses the parsed object. The file receives the original JSON text of each accepted object with one LF terminator. This preserves large integer IDs, escapes, whitespace and duplicate keys exactly as emitted. Consumers that parse large integers into JavaScript numbers may still round them.

### File errors

File opening is synchronous at startup and rotation, before cleanup. Writes are asynchronous. If opening or writing fails, the affected batch and subsequent batches for that segment go to stderr with the `FALLBACK:` prefix. A partial write may also leave a prefix in the log file. Rotation attempts to open the next file normally.

Resuming a nonempty log requires read access to its last byte. If the transport cannot read it, opening fails. If the file lacks a final LF, the transport preserves the existing bytes and inserts one LF before the first accepted record. The LF counts toward both size limits. If the record and LF would exceed the segment limit, the record starts a new segment without a leading LF. An idle restart or filtered input leaves the original bytes intact.

## Internal Functions

### `createRotatingFile()`

Manages the active file and rotation by date and size.

### `archiveLogFiles()`

Archives old log files.

### `cleanupOldFiles()`

Deletes old log files and archives.

### Size-based rotation

When `maxFileSizeMB` is enabled (since `2.1.0`), indexed files are used:

- `filename-YYYY-MM-DD.log` (first file of the day)
- `filename-YYYY-MM-DD-1.log`
- `filename-YYYY-MM-DD-2.log`

On startup and every date change, size rotation resumes the highest numbered log for that date. An index already archived in either directory is skipped. The next record starts a new segment only if it would exceed the limit of a nonempty file. A single oversized record stays intact.

## File Formats

Cleanup and archiving match regular files with the exact base name, a valid calendar date, an optional positive segment number without leading zeros and a supported extension. Use a distinct base name for each writer in a shared directory.

### Log Files
```
filename-YYYY-MM-DD.log
filename-YYYY-MM-DD-1.log
filename-YYYY-MM-DD-2.log
```

### Archives
- ZIP: `filename-YYYY-MM-DD.zip`
- GZIP: `filename-YYYY-MM-DD.tar.gz`
- TAR: `filename-YYYY-MM-DD.tar`

An archive is finalized in a temporary file before publication. If compression, reading or writing fails, the transport reports the error to stderr and keeps the source log. An existing archive is preserved on a name collision. Normal retention still applies. On volumes without hard links, an exclusive copy can be visible while it is in progress.
