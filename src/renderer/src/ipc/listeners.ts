/**
 * RB3E and the game listeners.
 */
import { CUE } from '../../../shared/ipcChannels'
import { orThrow } from './ipcResult'

// ---------------------------------------------------------------------------
// RB3E
// ---------------------------------------------------------------------------

export const getRb3Mode = () => window.api.invoke(CUE.RB3E_GET_MODE, undefined).then(orThrow)

export const getRb3Stats = () => window.api.invoke(CUE.RB3E_GET_STATS, undefined).then(orThrow)

export const getPacketFormatWarnings = () =>
  window.api.invoke(CUE.GET_PACKET_FORMAT_WARNINGS, undefined).then(orThrow)

export const getYargCueLifetime = () =>
  window.api.invoke(CUE.GET_YARG_CUE_LIFETIME, undefined).then(orThrow)

// ---------------------------------------------------------------------------
// Listener management
// ---------------------------------------------------------------------------

export const enableYarg = () => window.api.invoke(CUE.YARG_LISTENER_ENABLED, undefined)

export const disableYarg = () => window.api.invoke(CUE.YARG_LISTENER_DISABLED, undefined)

export const enableRb3 = () => window.api.invoke(CUE.RB3E_LISTENER_ENABLED, undefined)

export const disableRb3 = () => window.api.invoke(CUE.RB3E_LISTENER_DISABLED, undefined)

export const setListenCueData = (shouldListen: boolean) =>
  window.api.send(CUE.SET_LISTEN_CUE_DATA, shouldListen)
