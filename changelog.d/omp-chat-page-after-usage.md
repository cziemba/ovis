### Fixed
- The chat of a long omp conversation opens at once again. omp notes the tokens of each answer in its
  record, and where a message followed such a note, Ovis took it for one that goes back in the
  conversation: it read the whole record and sent all of it to the page. With a record of 270 MB that
  took seconds and more than a GB of memory each time, and a phone often got no chat at all.
