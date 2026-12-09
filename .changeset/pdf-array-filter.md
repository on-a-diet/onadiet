---
'@onadiet/pdf': patch
'onadiet': patch
---

PDF: slim JPEG images whose filter is written as a one-element array, `/Filter [ /DCTDecode ]`. Many PDF producers, bank statements and generated reports among them, use that form, and those images were being skipped, so such files came back "kept original" with nothing slimmed. Images that carry real decode parameters are still left untouched. A kept-original receipt now says why: there are no images it can safely re-encode, or it couldn't make the existing images smaller within the plan's settings.
