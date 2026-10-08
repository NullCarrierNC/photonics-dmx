/**
 * Website notifications: release notes, advisories and news, which main fetches and keeps.
 */
import { NOTICES } from '../../../shared/ipcChannels'
import { orThrow } from './ipcResult'

export const getNotices = () => window.api.invoke(NOTICES.GET_STATE, undefined).then(orThrow)

export const checkForNotices = () => window.api.invoke(NOTICES.CHECK_NOW, undefined).then(orThrow)

export const markNoticeRead = (id: number) => window.api.invoke(NOTICES.MARK_READ, id)

export const openNoticeLink = (id: number) => window.api.invoke(NOTICES.OPEN_LINK, id)

/** The notice's image as a data URL, or null when it has none to show. */
export const getNoticeImage = (id: number) => window.api.invoke(NOTICES.GET_IMAGE, id).then(orThrow)

export const setNoticesEnabled = (enabled: boolean) =>
  window.api.invoke(NOTICES.SET_ENABLED, enabled)
