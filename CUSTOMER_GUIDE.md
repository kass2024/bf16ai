# FlashAPI customer guide

[bf16.tech](https://bf16.tech/) shows the product website, API documentation, model pricing, and service status. The unified sign-in page at `/login` recognises both customer and administrator accounts and routes each to the right console. Public registration, payments, and model calls open after commercial launch. Private testers use their administrator-issued account through the authorized SSH tunnel. The customer console at `/flashapi/wallet` shows your prepaid balance, usage, payment orders, published model prices, and API keys in one place.

## 1. Create and secure your account

Open the FlashAPI homepage and select **Create an account**, or open `/register`. Choose a username, enter your email address, request a verification code with **Send code**, enter the six-digit code from your inbox, and choose a unique password. Create the account and sign in at `/login` with either your username or email address. The deployment sends the verification code with its configured SMTP sender. If the verification email is delayed, check your spam folder and confirm the address before requesting a new code. After signing in, open the gateway dashboard profile to manage your password, two-factor authentication, and active sessions. [Registration and login](https://docs.newapi.pro/en/docs/guide/feature-guide/user/auth).

## 2. Choose a model and fund your wallet

Open **Models & pricing** and copy the exact model ID listed for your account. Review the prices for your group and check how input, cached input, and output tokens are charged. Published routes can include DeepSeek V4.1 Flash (`deepseek-flash`) and DeepSeek V4 Pro (`deepseek-v4-pro`). Open **Wallet** to see your available balance and the payment methods offered to your account. [Model and wallet overview](https://docs.newapi.pro/en/docs/guide/feature-guide/user/quick-start).

Open the [customer console](https://bf16.tech/flashapi/wallet) to see your wallet balance in USD and choose a credit package. Pay securely by card through Stripe Checkout; credit is added to your prepaid USD wallet as soon as Stripe confirms the payment. In private testing, you can use a simulated order and ask the administrator to confirm it. Check the amount and payment details before confirming. Keep the Stripe receipt or checkout reference and check the payment status and wallet balance. If a charge succeeded and the wallet still shows the order as pending, contact support with the receipt reference, amount in USD, and payment time before paying again. Keep your card details and verification codes private.

## 3. Create an API key

Open the customer console and use **API keys** to create, reveal and revoke keys without leaving FlashAPI. Name each key for its application or environment, choose an optional spending limit and expiry, and optionally restrict it to specific published models. Select **Reveal** only when you need to copy the key into your application's secret store. Revoking a key takes effect immediately. You can also use the native dashboard sidebar under **API Keys**. Use a different key for each application or environment so you can revoke one independently. [API key management](https://docs.newapi.pro/en/docs/guide/feature-guide/user/token).

## 4. Send your first request

Start in **Playground** if you want to test a model in the browser. To test it from Windows PowerShell, replace `deepseek-flash` with the ID shown in your marketplace if it differs. The first command prompts for your FlashAPI key without showing it.

```powershell
$key = Read-Host "FlashAPI API key" -AsSecureString
try {
    $bearer = [Net.NetworkCredential]::new('', $key).Password
    $headers = @{ Authorization = "Bearer $bearer" }
    $body = @{
        model = 'deepseek-flash'
        messages = @(@{ role = 'user'; content = 'Reply with one short greeting.' })
        stream = $false
    } | ConvertTo-Json -Depth 4
    $response = Invoke-RestMethod -Method Post -TimeoutSec 60 `
        -Uri 'https://bf16.tech/v1/chat/completions' `
        -Headers $headers -ContentType 'application/json' -Body $body
    $response.choices[0].message.content
} finally {
    Remove-Variable -Name key,bearer,headers -ErrorAction SilentlyContinue
}
```

For an OpenAI-compatible SDK, set the base URL to `https://bf16.tech/v1` and use your FlashAPI key. The relay also supports thinking mode with `reasoning_content`, function and web tools, JSON output, vision images and files, stop sequences, logprobs, safety checks and conversation titles. See [API documentation](API_DOCUMENTATION.md) for the supported parameters and examples.

## 5. Track charges and troubleshoot

| What you see | What to check |
| --- | --- |
| An unexpected charge | Open the customer console **Usage** section or **Usage Logs** in the dashboard. Compare the timestamp, model, key, and token counts with the request your application sent. |
| Invalid key or HTTP 401 | Check your base URL, key, expiry, and whether the key was revoked. |
| Model unavailable or access denied | Use the exact model ID in **Models & pricing** and check your key's model and IP restrictions. |
| Insufficient balance or quota | Check both **Wallet** and the key's own spending limit. |
| HTTP 429 | Slow down and retry with increasing delays. Honor `Retry-After` if the response includes it. |
| Missing payment credit | Keep the original receipt and use the contact shown on the site's **Support** page. |

If a key is exposed, revoke it in **API Keys**, create a replacement, and update your application. Include the request ID, timestamp, model, and error code in a support request when available. Keep your full key, password, card details, and verification codes out of support messages. [Usage Logs](https://docs.newapi.pro/en/docs/guide/feature-guide/user/log).
