# What happened after the test passed?

I used to ask an AI agent whether the tests passed. Now I ask what the person on the other end could actually do.

Take a password reset. A developer can show me a passing test for the reset button. The server can accept the request. The email provider can accept the message. I can still be sitting at my desk, locked out.

I ran into a version of this while building a system where agents write software, review changes and check the result. I had a website preview with working pages and redirects. I could open the pages and follow the links. I still couldn’t tell you whether a message from the live contact form would make it to my inbox.

That was enough to finish the preview. I’d have needed a different check to announce that the live form worked.

When I wrote [the first version of Proof Gate](done-means-proven.md), I gave developers a way to label the evidence behind a claim. The tool could tell you a link looked like a GitHub pull request. That left a pretty important question open. Did anyone merge it?

The same thing happens in a spreadsheet. If I ask for one row per customer and get one row per email address, the work looks tidy. I want to see what happened to two customers who share an address before I replace my list.

So here’s the question I’d give anyone who works with AI.

> What did you actually check, and what did you see? What’s still uncertain? Give me one quick way to check the result myself.

The assistant can still get it wrong. That last question gives you a place to look.

Try it the next time you’re about to tell someone a problem is fixed. What would they try first?
