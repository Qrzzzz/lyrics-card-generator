# Personal site synchronization

The public documentation for this project is imported into [Qrzzzz.github.io](https://github.com/Qrzzzz/Qrzzzz.github.io) by the website's own scheduled workflow.

- The website checks upstream repositories once per day, at 03:23 UTC (11:23 China Standard Time, nominal schedule).
- When the pinned upstream commits change, the website imports the new snapshot, runs its validation and browser checks, and publishes only after the checks pass. Failed validation leaves the previously deployed site available.
- If the upstream commits have not changed, the website skips rebuilding and publishing.
- A maintainer can also manually run the website's deployment workflow; `refresh_sources` defaults to true.

No cross-repository notification workflow, personal access token, or Actions secret is required in this repository. Documentation changes are picked up by the next scheduled refresh.
