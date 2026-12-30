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
| `compressionLevel` | `number` | `6` | Archive compression level (0-9) |
| `archiveDirectory` | `string` | same as `logDirectory` | Directory for storing archives |
| `cleanupOnRotation` | `boolean` | `true` | Clean up old files on rotation |
| `archiveOnRotation` | `boolean` | `false` | Archive the closed segment on size rotation and older logs on date rotation, before cleanup |
| `maxFileSizeMB` | `number` | disabled | Rotate current day file when size limit is reached (since `2.1.0`) |
| `maxFiles` | `number` | disabled | Maximum managed files per directory (since `2.1.0`) |

## Main Functions

### `fileTransport(options: FileTransportOptions)`

Creates a transport for Pino logger.

**Parameters:**
- `options`: Configuration object `FileTransportOptions`

**Returns:**
- `Writable` stream that can be used as a transport for Pino

When `archiveOnRotation` is enabled, compression completes before the next batch is written. With separate directories, `maxFiles` applies independently to each after archiving. By default, closing the transport also archives old logs and reapplies the count limit. Disable compression with `archiveFormat: 'none'`.

### File errors

File opening is synchronous at startup and rotation, before cleanup. Writes are asynchronous. If opening or writing fails, the affected batch and subsequent batches for that segment go to stderr with the `FALLBACK:` prefix. A partial write may also leave a prefix in the log file. Rotation attempts to open the next file normally.

## Internal Functions

### `rotateLogFile()`

Rotates log file when date changes.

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

An archive is finalized in a temporary file before publication. If the destination already exists, both the archive and source log are kept and the error is reported to stderr. Normal retention still applies. On volumes without hard links, an exclusive copy can be visible while it is in progress.
