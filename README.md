# Proof Gate

**When AI says it’s done, how do you know?**

Paste this into the same conversation before you act on the answer.

```text
What did you actually check, and what did you see? What’s still uncertain? Give me one quick way to check the result myself.
```

You can use it in any chat. There’s nothing to install.

## Try it on a spreadsheet

Suppose you asked an assistant to clean up a customer list. It says, “Done. I removed the duplicates.”

Here’s an example of what you might learn when you ask.

> I kept the first row for each email address. I didn’t check whether two people share an address. Pick a shared address in the original and look up both names in the cleaned copy.

If two names became one, keep the original. Decide what counts as a duplicate before you import the list.

The answer is still a claim. **The useful part is the check you can do yourself.**

## Try another example

| When you hear | Ask for a check you can repeat |
| --- | --- |
| “Your flight includes a bag.” | Find the baggage allowance for your fare on the airline’s booking page. |
| “This study supports the headline.” | Open the cited table and compare who was studied with who the headline describes. |
| “The password reset works.” | Find out which site was tested and whether anyone signed in with the new password. |
| “The reminder ran.” | Look for the message in a test inbox. A scheduled job can finish before delivery. |
| “Revenue grew.” | Compare the dates on both totals. Is either period incomplete? |

Sometimes the right answer is “I couldn’t check that.” A useful handoff can end with a reason to wait.

## Save it for later

- [Instructions for AGENTS.md, CLAUDE.md and custom instructions](docs/instructions.md)
- [Why I ask what happened after the test passed](docs/after-the-test.md)
- [The original essay, Done Means Proven](docs/done-means-proven.md)

Did the check change what you did next? [Share an example](https://github.com/gregbond/proof-gate/issues/new) in your own words. Leave out names, private data and screenshots of real work.

## Optional developer tools

The [v0.3 CLI and GitHub Action](docs/cli.md) check structured evidence in tasks and pull requests. A passing URL format check says nothing about whether a change merged. A successful HTTP response alone can’t tell you whether someone completed the task. Read the [verifier limits](docs/cli.md#what-v03-can-and-cannot-prove) before relying on a pass.

Made by [Greg Bond](https://gregbond.io/proof-gate). [MIT license](LICENSE)
