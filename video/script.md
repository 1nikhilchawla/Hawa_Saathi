# Hawa Saathi — demo narration

Every number below is a `{placeholder}` filled from `video/facts.json` by `video/fill_script.mjs`
(never typed here). `|spoken` gives the form the voice reads (units in words); captions use the
on-screen form. Narration lines start with `>`. Target ~130 words a minute; the typing and the
results carry the pauses. Ch 0 (the /brag intro) keeps its own voiceover in its brag plan.

## Ch1 · 1/7 · Set up your household · 0:20–1:05

> Hawa Saathi starts with your household, not a preset. I pick Anand Vihar.
> Safety first: nothing is burning indoors.
> Now I describe our day in Hinglish, the way families actually talk.
> This is the GenAI step: {model|spoken} turns the sentence into a schedule.
> I send only a redacted copy: names, numbers and health words are removed first.
> Beside the app: the redacted prompt in, and the structured reply out.
> It only suggests; I confirm.
> Now an office day, typed the same way: office, the gym, and working from home tomorrow.
> If it really reads my words, the suggestion should change.
> It does: the shift is fixed, and nothing can move.
> Back to our school day: I pick the errand's start, and build the plan.

## Ch2 · 2/7 · Your plan and its impact · 1:05–1:40

> Here's the plan: the errand at {household_a.best_window|spoken}, {household_a.delta|spoken} less smoke breathed than at {household_a.baseline_window|start}.
> Two receipts: the air you breathe, and the pollution you release.
> Every number opens to its source and its method.
> The {household_a.missing_hour|plain} gap stays a gap, never a zero.
> Missing details say estimate unavailable, never a guess.
> I type the room's size,
> and get a cleaner target: {household_a.room.cadr|spoken}.

## Ch3 · 3/7 · Live edge cases · 1:40–2:05

> Now let's push it. What if the errand can only happen later in the day?
> It re-ranks: {after_14.after_window|spoken}, {after_14.after_delta|spoken} less.
> Leave out how we travel, and the release receipt says not entered, not zero.
> And Dwarka, {dwarka.dwarka_km} kilometres from the nearest station?
> No times are compared, rather than borrow someone else's air.

## Ch4 · 4/7 · GenAI in action · 2:05–2:40

> Here is where the AI sits. Your words are redacted, {model|spoken} answers in strict JSON, validators check it, and calculators own every number.
> "Do plants clean smoke?" An answer from reviewed sources, cited.
> The plan explained in Hindi; the numbers still come from the calculators.
> And something out of scope: who wins tomorrow's cricket match?
> It won't guess, and it still shows the emergency line.

## Ch5 · 5/7 · Safety first · 2:40–3:05

> Safety beats everything, without crying wolf. A school fire drill is not an emergency, so no false alarm.
> But type ghar mein aag lagi hai, there's a fire at home,
> and routine advice stops: Call {help_number} takes focus, and no AI call is made.

## Ch6 · 6/7 · For communities · 3:05–3:20

> For communities: a housing-society notice in Hindi, built only from public facts: the station reading, the dated GRAP order, one free step.
> For Karkarduma it names the nearest station, {karkarduma.karkarduma_km} kilometres away.

## Ch7 · 7/7 · Tested and accessible · 3:20–3:32

> Under the hood: {tests.pytest} Python and {tests.vitest} web tests, and {tests.safety_vectors} safety phrases in three languages{tests.ci|ci_clause}.

## Ch8 · Outro · 3:32–3:42

> Hawa Saathi. Cleaner hours, honest numbers, help first.
