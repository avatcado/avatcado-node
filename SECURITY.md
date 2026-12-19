# Security policy

Send a private report to [hello@avatcado.com](mailto:hello@avatcado.com) with “Node SDK security” in the subject. Include the SDK version, Node.js version, impact and a minimal reproduction with dummy data. Keep vulnerability reports out of public issues until a fix is available.

Security fixes target the latest supported npm release. Keep your application on a supported Node.js version.

Use the SDK on a trusted server. Never include a key in a browser bundle. Revoke exposed API keys immediately. Replace a compromised webhook secret and update the receiver before processing more deliveries. Verify the raw body before decoding it and use a durable record to deduplicate work.

Avoid raw transport logs, customer identifiers, webhook headers and whole error objects in reports. Select a safe error code and an opaque request ID. A custom fetch implementation must honor cancellation and refuse redirects.
