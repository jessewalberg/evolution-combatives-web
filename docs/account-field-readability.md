# Account field readability

PROD-3565 and PROD-3566 cover the login and password reset pages. Keep field borders at least 3:1 against adjacent surfaces in both themes. Underline Sign up even without hover. Keep visible field labels and remove redundant clipped hints. Let the reset action wrap when text doubles.

Verify in Chromium at 375, 390, 768, 1024, 1280 and 1440 CSS pixels with 16px and 32px default fonts. Check keyboard focus, full button text and horizontal overflow without submitting either form. Revert the route changes to roll back.
