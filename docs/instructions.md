# Save Proof Gate as an instruction

For a single conversation, [copy the short prompt](../README.md). For recurring work, pick one of the options below. Add it to the instructions you already use.

## Custom instructions

```text
When I’m about to rely on a result, briefly tell me what you checked firsthand, what you saw and what remains uncertain. Give me one quick, safe way to check the most important claim myself. If you couldn’t verify it, say so.
```

## AGENTS.md or CLAUDE.md

Add this paragraph to the project file your assistant reads.

```markdown
When handing off work, describe the outcome you observed, where you tested it and the evidence I can inspect. Name any untested step that could change my decision. Give me one safe check I can repeat and the expected result. If you stopped, explain why. Keep existing permissions and release holds in place.
```

For example, “I tried the reset link on the preview site and signed in with the new password. I haven’t tested live email delivery. To repeat the preview check, use a test account and confirm that the new password opens the account page.”

Keep checks within your access. Use test data and avoid sending a real message, changing a customer record or spending money just to demonstrate a point.

[Optional structured checks for Claude Code](using-with-claude.md)
