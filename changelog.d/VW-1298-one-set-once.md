### Fixed

- **A set on two units is one set, also when one side was seen late.** When the server saw the first reps of one side more than 5 seconds after the other side's, it kept the two sides as two sets, and counted the weight of only one of them. Now two sides that lift the same exercise at the same time are one set (VW-1298).
- **A set longer than 90 seconds stays in one piece.** A unit that sends its reps and nothing else had its set closed after 90 seconds, in the middle of the reps, and the rest was saved as a second set. Now each rep keeps the set open (VW-1298).
