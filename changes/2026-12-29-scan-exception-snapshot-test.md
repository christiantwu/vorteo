### Maintenance

- The secret scan accepts the literal word `SECRET_TOKEN` in the first-paint snapshot test, which uses it to prove that credentials are never saved.

## Maintenance review

Scope: one exception in `.gitleaks.toml`, limited to one rule, one test file and that exact word. A real-looking token in the same file is still refused. README unchanged.
