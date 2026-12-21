/** Small structural types shared by the data slices. */
export interface FallbackLike {
  notify?: (level: string, message: string) => void
  setDraft?: (text: string) => void
  state?: unknown
}
