#!/usr/bin/env bun
// Exercise the webhook reconciliation path offline, including the entitlement write.
import assert from 'node:assert/strict'
import { reconcileStripeWebhookEvent } from '../src/server/webhooks/stripe-reconcile.ts'

const owner = '00000000-0000-4000-8000-000000000001'
const customer = 'cus_sole'
const price = 'price_sole_owner'
process.env.STRIPE_BEGINNER_PRICE_ID = price

const subscription = {
    id: 'sub_sole',
    customer,
    status: 'canceled',
    items: { data: [{ price: { id: price } }] },
}
const tagged = { ...subscription, id: 'sub_tagged', metadata: { userId: owner } }

async function reconcile(name, {
    target = subscription,
    listed = [target],
    searched = [],
    customerOwner = owner,
} = {}) {
    const writes = []
    const event = {
        id: `evt_${name}`,
        type: target.status === 'canceled' ? 'customer.subscription.deleted' : 'customer.subscription.updated',
        created: 1700000000,
        data: { object: { id: target.id } },
    }
    const source = {
        async retrieve(id) {
            assert.equal(id, target.id)
            return target
        },
        async listByCustomer(id) {
            return listed.filter((sub) => sub.customer === id)
        },
        async searchByUserId(id) {
            assert.equal(id, owner)
            if (searched instanceof Error) throw searched
            return searched
        },
    }
    const db = {
        async ownerForCustomer(id) { return id === customer ? customerOwner : null },
        async readVersion() { return 1 },
        async listCustomerIds() { return [customer] },
        async apply(input) {
            writes.push(input)
            return 'applied'
        },
    }
    const outcome = await reconcileStripeWebhookEvent(event, source, db)
    return { outcome, writes }
}

for (const status of ['canceled', 'past_due', 'paused', 'unpaid', 'active', 'trialing']) {
    const { outcome, writes } = await reconcile(status, { target: { ...subscription, status } })
    assert.deepEqual(outcome, { status: 'applied', retryable: false }, status)
    assert.equal(writes.length, 1, status)
    const [write] = writes
    assert.equal(write.userId, owner)
    assert.equal(write.stripeCustomerId, customer)
    assert.equal(write.stripeSubscriptionId, subscription.id)
    assert.equal(write.status, status)
    assert.equal(write.tier, ['active', 'trialing'].includes(status) ? 'tier1' : 'none', status)
}

const lag = { outcome: { status: 'search_lag', retryable: true }, writes: [] }
assert.deepEqual(await reconcile('tagged_lag', { target: tagged }), lag)
assert.deepEqual(await reconcile('mixed_lag', { listed: [subscription, tagged] }), lag)
assert.deepEqual(await reconcile('failed_search', { searched: new Error('Search unavailable') }), lag)
assert.deepEqual(await reconcile('unconfirmed', { searched: [{ ...tagged, status: 'active' }] }), lag)
assert.deepEqual(await reconcile('stale_tag', { searched: [{ ...tagged, id: subscription.id }] }), lag)
assert.deepEqual(await reconcile('wrong_customer', {
    target: tagged,
    searched: [{ ...tagged, customer: 'cus_other' }],
}), lag)
assert.deepEqual(await reconcile('empty_list', { listed: [] }), lag)

const confirmed = await reconcile('confirmed', { target: tagged, searched: [tagged] })
assert.deepEqual(confirmed.outcome, { status: 'applied', retryable: false })
assert.equal(confirmed.writes[0].tier, 'none')

// The database adapter returns null for both shared and unknown customers.
assert.deepEqual(await reconcile('no_sole_owner', { customerOwner: null }), {
    outcome: { status: 'unresolved', retryable: false },
    writes: [],
})
console.log('PASS Stripe sole-owner reconciliation, tier selection, search lag and ownership checks')
