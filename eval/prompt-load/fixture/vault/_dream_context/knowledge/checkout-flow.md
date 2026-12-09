---
name: Checkout flow
description: How the checkout works and how a failed payment is retried
tags: [checkout, payment]
updated: "2026-12-01"
---

## Steps

The checkout has three steps: cart, address, payment.

## Failed payment

A failed payment is retried twice, 2 seconds apart, then the user sees the error card. Decided 2026-11-20: never retry a card decline.
