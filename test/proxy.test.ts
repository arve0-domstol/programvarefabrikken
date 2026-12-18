import test from "node:test";
import assert from "node:assert/strict";
import { fjernPlasshaldarFråStreng, lagSlackAgent, lagSlackRequestInterceptor, proxyUrlMiljø } from "../src/proxy.ts";

test("ingen proxy i miljøet gir undefined", () => {
	assert.equal(proxyUrlMiljø({}), undefined);
	assert.equal(lagSlackAgent({}), undefined);
});

test("https_proxy (små bokstavar) gir ein agent", () => {
	const env = { https_proxy: "http://proxy.example:3128" };
	assert.equal(proxyUrlMiljø(env), "http://proxy.example:3128");
	assert.ok(lagSlackAgent(env));
});

test("HTTPS_PROXY som reserve", () => {
	const env = { HTTPS_PROXY: "http://proxy.example:3128" };
	assert.equal(proxyUrlMiljø(env), "http://proxy.example:3128");
	assert.ok(lagSlackAgent(env));
});

test("små bokstavar vinn framfor store", () => {
	const env = { https_proxy: "http://a:1", HTTPS_PROXY: "http://b:2" };
	assert.equal(proxyUrlMiljø(env), "http://a:1");
});

test("fjernPlasshaldarFråStreng fjernar token-parameter", () => {
	const plasshaldarar = ["sbx-cs-abc"];
	assert.equal(fjernPlasshaldarFråStreng("token=sbx-cs-abc&foo=1", plasshaldarar), "foo=1");
	assert.equal(fjernPlasshaldarFråStreng("foo=1&token=sbx-cs-abc", plasshaldarar), "foo=1");
	assert.equal(fjernPlasshaldarFråStreng("token=sbx-cs-abc", plasshaldarar), "");
	assert.equal(fjernPlasshaldarFråStreng("foo=1&bar=2", plasshaldarar), "foo=1&bar=2");
	assert.equal(fjernPlasshaldarFråStreng("xtoken=sbx-cs-abc", plasshaldarar), "xtoken=sbx-cs-abc");
	assert.equal(fjernPlasshaldarFråStreng("token=xoxb-ekte", plasshaldarar), "token=xoxb-ekte");
	assert.equal(fjernPlasshaldarFråStreng("a=1&token=sbx-cs-abc&b=2", plasshaldarar), "a=1&b=2");
});

test("fjernPlasshaldarFråStreng er no-op utan plasshaldarar", () => {
	assert.equal(fjernPlasshaldarFråStreng("token=sbx-cs-abc", []), "token=sbx-cs-abc");
});

test("interceptor fjernar plasshaldar frå streng-data", () => {
	const interceptor = lagSlackRequestInterceptor(["sbx-cs-abc"]);
	const config = { data: "token=sbx-cs-abc&channel=C123" };
	assert.deepEqual(interceptor(config), { data: "channel=C123" });
});

test("interceptor fjernar plasshaldar frå object-data", () => {
	const interceptor = lagSlackRequestInterceptor(["sbx-cs-abc"]);
	const config = { data: { token: "sbx-cs-abc", channel: "C123" } };
	assert.deepEqual(interceptor(config), { data: { channel: "C123" } });
	// I object-form fjernar vi berre token-nøklen, ikkje vilkår som helst parameter
	const annet = { data: { foo: "sbx-cs-abc", channel: "C123" } };
	assert.deepEqual(interceptor(annet), { data: { foo: "sbx-cs-abc", channel: "C123" } });
});

test("interceptor liggFormData uppført", () => {
	const interceptor = lagSlackRequestInterceptor(["sbx-cs-abc"]);
	const formData = { append: () => undefined };
	const config = { data: formData };
	assert.deepEqual(interceptor(config), { data: formData });
});