const { Client, Tools } = require('./client.js');

function createTestClient(opts = {}) {
	const client = new Client({
		username: 'PS-Client',
		sparse: true,
		...opts,
	});
	client.rooms = new Map();
	client.users = new Map();
	client.status.connected = true;
	client.status.loggedIn = true;
	client.status.username = 'PS-Client';
	client.status.userid = 'psclient';
	return client;
}

function queuePM(client, target, text, sent = jest.fn(), fail = jest.fn()) {
	client._queued.push({
		content: `|/pm ${target},${text}`,
		pmTarget: Tools.toID(target),
		pmText: text,
		sent,
		fail,
	});
}

describe('PM redirect and rename resolution', () => {
	it('populates pmTarget and pmText in _activateQueue and leaves room messages untouched', () => {
		jest.useFakeTimers();
		try {
			const client = createTestClient({ throttle: 10 });
			client.send = jest.fn();
			client._queue.push(
				{ content: '|/pm Some User,Hello world', sent: jest.fn(), fail: jest.fn() },
				{ content: 'lobby|Chat message', sent: jest.fn(), fail: jest.fn() },
				{ content: '|/pm Some User,/invite lobby', sent: jest.fn(), fail: jest.fn() }
			);

			client._activateQueue();
			jest.advanceTimersByTime(10);

			expect(client._queued).toHaveLength(2);
			expect(client._queued[0].pmTarget).toBe('someuser');
			expect(client._queued[0].pmText).toBe('Hello world');
			expect(client._queued[1].pmTarget).toBeUndefined();
			expect(client._queued[1].pmText).toBeUndefined();
			clearInterval(client.queueTimer);
		} finally {
			jest.useRealTimers();
		}
	});

	it('updates the users Map and records oldId in alts on rename', () => {
		const client = createTestClient();
		const user = client.addUser(' Old Name');
		user.alts.add('earliername');

		client.receiveMsg('|n|+Renamed User|oldname');

		expect(client.users.get('oldname')).toBeUndefined();
		const renamed = client.users.get('renameduser');
		expect(renamed).toBe(user);
		expect(renamed.userid).toBe('renameduser');
		expect(renamed.id).toBe('renameduser');
		expect(renamed.name).toBe('Renamed User');
		expect(renamed.alts.has('oldname')).toBe(true);
		expect(renamed.alts.has('earliername')).toBe(true);
	});

	it('updates display name without adding self to alts on same-ID rename', () => {
		const client = createTestClient();
		const user = client.addUser(' otheruser');

		client.receiveMsg('|n|+Other User|otheruser');

		expect(client.users.size).toBe(1);
		expect(client.users.get('otheruser')).toBe(user);
		expect(user.name).toBe('Other User');
		expect(user.alts.has('otheruser')).toBe(false);
	});

	it('merges alts and waits when renaming onto an existing user entry', () => {
		const client = createTestClient();
		const oldUser = client.addUser(' Old User');
		const existingNew = client.addUser(' New User');
		oldUser.alts.add('alpha');
		existingNew.alts.add('beta');
		const sharedWait = { id: 1, condition: () => false, resolve: jest.fn() };
		const uniqueWait = { id: 2, condition: () => false, resolve: jest.fn() };
		oldUser._waits.push(sharedWait);
		existingNew._waits.push(sharedWait, uniqueWait);

		client.receiveMsg('|n|+New User|olduser');

		expect(client.users.get('olduser')).toBeUndefined();
		const merged = client.users.get('newuser');
		expect(merged).toBe(oldUser);
		expect(merged.alts.has('olduser')).toBe(true);
		expect(merged.alts.has('alpha')).toBe(true);
		expect(merged.alts.has('beta')).toBe(true);
		expect(merged._waits).toHaveLength(2);
		expect(merged._waits.map(w => w.id)).toEqual([1, 2]);
	});

	it('resolves a redirected PM after an observed rename', () => {
		const client = createTestClient();
		client.addUser(' Old User');
		const sent = jest.fn();
		queuePM(client, 'olduser', 'Hello there', sent);

		client.receiveMsg('|n|+New User|olduser');
		client.receiveMsg('|pm| PS-Client|+New User|Hello there');

		expect(sent).toHaveBeenCalledTimes(1);
		expect(sent.mock.calls[0][0].target.userid).toBe('newuser');
		expect(client._queued).toHaveLength(0);
	});

	it('creates missing target and records alt when resolving an unobserved rename', () => {
		const client = createTestClient();
		const sent = jest.fn();
		queuePM(client, 'olduser', 'Secret message', sent);

		client.receiveMsg('|pm| PS-Client|+Renamed User|Secret message');

		const target = client.users.get('renameduser');
		expect(target).toBeDefined();
		expect(target.alts.has('olduser')).toBe(true);
		expect(sent).toHaveBeenCalledTimes(1);
		expect(sent.mock.calls[0][0].target).toBe(target);
		expect(client._queued).toHaveLength(0);
	});

	it('prefers exact match over known-alt and fallback candidates', () => {
		const client = createTestClient();
		const charlie = client.addUser(' Charlie');
		charlie.alts.add('charlieold');

		const fallbackSent = jest.fn();
		const exactSent = jest.fn();
		const altSent = jest.fn();
		queuePM(client, 'stranger', 'Same text', fallbackSent);
		queuePM(client, 'charlieold', 'Same text', altSent);
		queuePM(client, 'charlie', 'Same text', exactSent);

		client.receiveMsg('|pm| PS-Client|+Charlie|Same text');
		expect(exactSent).toHaveBeenCalledTimes(1);
		expect(altSent).not.toHaveBeenCalled();
		expect(fallbackSent).not.toHaveBeenCalled();
		expect(client._queued).toHaveLength(0);
	});

	it('prefers known-alt match over an earlier fallback candidate', () => {
		const client = createTestClient();
		const charlie = client.addUser(' Charlie');
		charlie.alts.add('charlieold');

		const fallbackSent = jest.fn();
		const altSent = jest.fn();
		const newerSent = jest.fn();
		queuePM(client, 'stranger', 'Same text', fallbackSent);
		queuePM(client, 'charlieold', 'Same text', altSent);
		queuePM(client, 'delta', 'Later text', newerSent);

		client.receiveMsg('|pm| PS-Client|+Charlie|Same text');
		expect(altSent).toHaveBeenCalledTimes(1);
		expect(fallbackSent).not.toHaveBeenCalled();
		expect(newerSent).not.toHaveBeenCalled();
		expect(client._queued).toHaveLength(1);
		expect(client._queued[0].content).toBe('|/pm delta,Later text');
	});

	it('drains and fails earlier queued PMs when noFailMessages is enabled, keeping newer entries queued', () => {
		const client = createTestClient({ noFailMessages: true });
		const droppedFail = jest.fn();
		const bobSent = jest.fn();
		const newerFail = jest.fn();
		queuePM(client, 'alice', 'Dropped', jest.fn(), droppedFail);
		queuePM(client, 'bob', 'Done', bobSent);
		queuePM(client, 'carol', 'Still waiting', jest.fn(), newerFail);

		client.receiveMsg('|pm| PS-Client| Bob|Done');

		expect(droppedFail).toHaveBeenCalledTimes(1);
		expect(droppedFail).toHaveBeenCalledWith('|/pm alice,Dropped');
		expect(bobSent).toHaveBeenCalledTimes(1);
		expect(newerFail).not.toHaveBeenCalled();
		expect(client._queued).toHaveLength(1);
		expect(client._queued[0].content).toBe('|/pm carol,Still waiting');
	});

	it('drains and fails matching offline and not-found PM errors without throwing on empty _waits', () => {
		const client = createTestClient({ noFailMessages: true });
		const earlierFail = jest.fn();
		const offlineFail = jest.fn();
		const ghostFail = jest.fn();
		const newerFail = jest.fn();
		queuePM(client, 'earlier', 'Missed', jest.fn(), earlierFail);
		queuePM(client, 'offlineuser', 'Hello offline', jest.fn(), offlineFail);
		queuePM(client, 'ghost', 'Hello ghost', jest.fn(), ghostFail);
		queuePM(client, 'carol', 'Still waiting', jest.fn(), newerFail);

		expect(() => client.receiveMsg('|pm| PS-Client| offlineuser|/error User offlineuser is offline.')).not.toThrow();
		expect(earlierFail).toHaveBeenCalledWith('|/pm earlier,Missed');
		expect(offlineFail).toHaveBeenCalledWith('|/pm offlineuser,Hello offline');
		expect(ghostFail).not.toHaveBeenCalled();
		expect(newerFail).not.toHaveBeenCalled();
		expect(client._queued).toHaveLength(2);

		expect(() => client.receiveMsg('|pm| PS-Client| ghost|/error User ghost not found. Did you misspell their name?')).not.toThrow();
		expect(ghostFail).toHaveBeenCalledWith('|/pm ghost,Hello ghost');
		expect(newerFail).not.toHaveBeenCalled();
		expect(client._queued).toHaveLength(1);
		expect(client._queued[0].content).toBe('|/pm carol,Still waiting');
	});

	it('resolves identical fallback text in FIFO order', () => {
		const client = createTestClient();
		const firstSent = jest.fn();
		const secondSent = jest.fn();
		queuePM(client, 'alice', 'ping', firstSent);
		queuePM(client, 'bob', 'ping', secondSent);

		client.receiveMsg('|pm| PS-Client| AliceTwo|ping');
		expect(firstSent).toHaveBeenCalledTimes(1);
		expect(secondSent).not.toHaveBeenCalled();
		expect(client.users.get('alicetwo').alts.has('alice')).toBe(true);

		client.receiveMsg('|pm| PS-Client| BobTwo|ping');
		expect(secondSent).toHaveBeenCalledTimes(1);
		expect(client.users.get('bobtwo').alts.has('bob')).toBe(true);
		expect(client._queued).toHaveLength(0);
	});

	it('parses target at the first comma when message text contains commas and pipes', () => {
		const client = createTestClient();
		const sent = jest.fn();
		queuePM(client, 'olduser', 'a,b|c', sent);

		client.receiveMsg('|pm| PS-Client| NewUser|a,b|c');

		expect(sent).toHaveBeenCalledTimes(1);
		expect(sent.mock.calls[0][0].content).toBe('a,b|c');
		expect(client.users.get('newuser').alts.has('olduser')).toBe(true);
	});

	it('recognizes self when sender casing or away status differs', () => {
		const client = createTestClient();
		const sent = jest.fn();
		queuePM(client, 'alice', 'Hey', sent);

		client.receiveMsg('|pm| ps-client@!|+AliceTwo|Hey');

		expect(sent).toHaveBeenCalledTimes(1);
		expect(sent.mock.calls[0][0].target.userid).toBe('alicetwo');
	});

	it('preserves /ip raw handling when recipient is ~', () => {
		const client = createTestClient();
		const activateListener = jest.fn();
		client.on('activate', activateListener);
		client._activateQueue = jest.fn();

		client.receiveMsg('|pm| PS-Client|~|/raw <small style="color:gray">(trusted)</small>');

		expect(client.users.get('~')).toBeUndefined();
		expect(client.users.get('')).toBeUndefined();
		expect(client.users.size).toBe(1);
		expect(client.users.get('psclient')).toBeDefined();
		expect(client.isTrusted).toBe(true);
		expect(activateListener).toHaveBeenCalledTimes(1);
	});

	it('resolves User#send promise when server echoes a redirected PM', async () => {
		const client = createTestClient({ throttle: 10 });
		client.send = jest.fn(messages => {
			if (messages.includes('|/pm oldname,Hello redirect')) {
				setImmediate(() => client.receiveMsg('|pm| PS-Client|+NewName|Hello redirect'));
			}
		});
		client._activateQueue();

		try {
			const user = client.addUser(' OldName');
			const msg = await user.send('Hello redirect');
			expect(msg.target.userid).toBe('newname');
			expect(msg.content).toBe('Hello redirect');
			expect(msg.target.alts.has('oldname')).toBe(true);
		} finally {
			clearInterval(client.queueTimer);
		}
	});
});
