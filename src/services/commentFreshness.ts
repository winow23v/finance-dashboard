// A stored AI comment needs a rewrite when an annual report was filed after the comment was written.
// (sourceDate is the date of the cited material, which may be an older article: it is not the trigger.)
export function commentOutdated(comment: { generatedAt: string } | undefined, latestFiling: string | null | undefined) {
  return !!comment && !!latestFiling && /^\d{4}-\d{2}-\d{2}$/.test(latestFiling) && latestFiling > comment.generatedAt.slice(0, 10)
}
