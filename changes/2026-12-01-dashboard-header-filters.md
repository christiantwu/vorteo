### Improvements

- Dashboard filters now sit in the page header as compact dropdowns beside the search field and stay in place while the dashboard scrolls. When the page is too narrow to hold them beside the title, including on phones, they sit in a fixed row under it.

## Maintenance review

Interface only. Environment and time range use the same dropdown as the project filter, placed through the page layout's existing header actions and fixed header slots. Updated the Installation dashboard inventory entry. No test added: the change is layout, which the testing budget excludes. The header holds the filters only when the measured page width fits them beside the title, so an open sidebar or a long environment label never hides the title. Environment labels pass to the dropdown as JSON pairs, so tabs or newlines in a label cannot create or truncate options.
