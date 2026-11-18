/**
 * Starts this page's log forwarding as the module loads. `main.tsx` imports it before anything
 * else, so whatever a later import logs or throws while it loads already reaches the log file.
 */
import { installLogForwarding } from './utils/logForwarding'

installLogForwarding()
