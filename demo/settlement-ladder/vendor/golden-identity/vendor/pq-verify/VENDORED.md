# Vendored: Genesis402 post-quantum verify-only kit

- Source: FTHTrading/402-truth, main branch, directory pq/ (public: https://github.com/FTHTrading/402-truth/tree/main/pq)
- Source commit: 703f983e95b08398a5e29e421f422782ec2f9982 (merge of PR #11, 2026-12-14 8:48 AM ET)
- Pinned in config/shared.json as verifier.commit, and in every card as receiptSigning.verifier
- License: MIT (see LICENSE)
- Contents: src/, bin/, LICENSE, README.md and two small fixtures. No signing code, no seeds, no network calls.
- The nine files above are byte-identical to pq/ at that commit (checked file by file when re-vendored from the earlier branch copy d4588d87).
- Do not edit these files by hand. To update: copy pq/ from a newer 402-truth main commit, update the commit here and in config/shared.json.
