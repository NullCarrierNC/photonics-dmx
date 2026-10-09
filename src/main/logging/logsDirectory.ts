import * as path from 'path'
import { app } from 'electron'

/** The folder the daily log files are written to. */
export function logsDirectory(): string {
  return path.join(app.getPath('appData'), 'Photonics.rocks', 'logs')
}
