import { useSyncExternalStore } from 'react'

export const DECIMALS = [0, 1, 2] as const
export type Decimals = typeof DECIMALS[number]
const STORAGE_KEY = 'dsh-codex-oauth.quotaDecimals'
const formats = DECIMALS.map((digits) => new Intl.NumberFormat('en-US', {
  minimumFractionDigits: digits, maximumFractionDigits: digits,
}))

export function formatQuota(value: number, digits: Decimals) {
  return `${formats[digits]!.format(value)}%`
}

// A display preference only. Keep it separate from the in-flight quota snapshot.
const listeners = new Set<() => void>()
let preference: { digits: Decimals; unsaved: boolean } | undefined

function getPreference() {
  if (!preference) {
    let saved: string | null = null
    try { saved = window.localStorage.getItem(STORAGE_KEY) } catch { /* Storage is optional. */ }
    preference = { digits: saved === '2' ? 2 : saved === '1' ? 1 : 0, unsaved: false }
  }
  return preference
}

function setDigits(digits: Decimals) {
  let unsaved = false
  try { window.localStorage.setItem(STORAGE_KEY, String(digits)) } catch { unsaved = true }
  preference = { digits, unsaved }
  listeners.forEach((notify) => notify())
}

function subscribe(notify: () => void) {
  listeners.add(notify)
  return () => { listeners.delete(notify) }
}

export function useQuotaPrecision() {
  return { ...useSyncExternalStore(subscribe, getPreference), setDigits }
}
