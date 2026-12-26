const { expect } = require("chai");
const { ethers } = require("hardhat");
const { loadFixture, time } = require("@nomicfoundation/hardhat-network-helpers");

const U = (n) => ethers.parseUnits(String(n), 6);
const H = (s) => ethers.id(s);
const START = 1735689600; // 1 Jan 2025
const END = 1748649600; // 31 May 2025
const WINDOW = 120;
const PAID = 5n;
const REFUNDED = 6n;

async function deploy() {
  const [owner, funder, village, verifier, buyer, stranger] = await ethers.getSigners();
  const usdc = await ethers.deployContract("MockUSDC");
  const arb = await ethers.deployContract("SimulatedArbitrator");
  const escrow = await ethers.deployContract("FahSaiEscrow", [usdc, arb, "0x", arb, "{}", verifier, WINDOW]);
  const cert = await ethers.getContractAt("CleanAirCertificate", await escrow.certificate());
  const market = await ethers.deployContract("CertificateMarket", [usdc, cert]);
  for (const a of [funder, buyer]) await usdc.mint(a, U(100));
  await usdc.connect(funder).approve(escrow, U(100));
  const fund = () => escrow.connect(funder).fund(village, U(10), H("plot"), "plot.json", START, END);
  return { owner, funder, village, verifier, buyer, stranger, usdc, arb, escrow, cert, market, fund };
}

async function reported(clean) {
  const c = await loadFixture(deploy);
  await c.fund();
  await c.escrow.connect(c.village).sign(1, 4, H("guide"));
  await c.escrow.connect(c.verifier).report(1, clean, H("evidence"), "evidence.json");
  return c;
}

async function disputed(clean) {
  const c = await reported(clean);
  await c.escrow.connect(clean ? c.funder : c.village).challenge(1, { value: await c.arb.FEE() });
  return c;
}

describe("Lifecycle A: clean season", () => {
  it("pays 3 upfront, then 7, and issues a certificate to the funder", async () => {
    const c = await loadFixture(deploy);
    await c.fund();
    expect(await c.usdc.balanceOf(c.escrow)).to.equal(U(10));
    await c.escrow.connect(c.village).sign(1, 4, H("guide"));
    expect(await c.usdc.balanceOf(c.village)).to.equal(U(3));
    await c.escrow.connect(c.verifier).report(1, true, H("e"), "e.json");
    await expect(c.escrow.finalize(1)).to.be.revertedWithCustomError(c.escrow, "TooEarly");
    await time.increase(WINDOW + 1);
    await c.escrow.connect(c.stranger).finalize(1);
    expect(await c.usdc.balanceOf(c.village)).to.equal(U(10));
    expect(await c.usdc.balanceOf(c.escrow)).to.equal(0);
    expect(await c.cert.ownerOf(1)).to.equal(c.funder.address);
    expect((await c.cert.record(1)).evidenceHash).to.equal(H("e"));
    await expect(c.escrow.finalize(1)).to.be.revertedWithCustomError(c.escrow, "WrongStatus");
  });
});

describe("Lifecycle B: burned, then disputed", () => {
  it("returns 7 to the funder when jurors find a burn", async () => {
    const c = await disputed(false);
    await c.arb.giveRuling(0, 2);
    expect(await c.usdc.balanceOf(c.funder)).to.equal(U(97));
    expect(await c.usdc.balanceOf(c.village)).to.equal(U(3));
    expect(await c.cert.nextId()).to.equal(1n);
  });

  it("pays the village when jurors overturn the report", async () => {
    const c = await disputed(false);
    await c.arb.giveRuling(0, 1);
    expect(await c.usdc.balanceOf(c.village)).to.equal(U(10));
    expect(await c.cert.ownerOf(1)).to.equal(c.funder.address);
  });

  for (const clean of [true, false]) {
    it(`keeps the report (clean=${clean}) when jurors cannot decide`, async () => {
      const c = await disputed(clean);
      await c.arb.giveRuling(0, 0);
      expect((await c.escrow.agreement(1)).status).to.equal(clean ? PAID : REFUNDED);
    });
  }

  it("lets the funder challenge a clean report", async () => {
    const c = await disputed(true);
    await c.arb.giveRuling(0, 2);
    expect(await c.usdc.balanceOf(c.funder)).to.equal(U(97));
  });

  it("refunds the funder if a burn report is not challenged", async () => {
    const c = await reported(false);
    await time.increase(WINDOW + 1);
    await c.escrow.finalize(1);
    expect(await c.usdc.balanceOf(c.funder)).to.equal(U(97));
  });

  it("anyone can apply a ruling that Kleros recorded but did not deliver, once", async () => {
    const c = await disputed(false);
    const settle = () => c.escrow.connect(c.stranger).settleRuling(1);
    await expect(settle()).to.be.revertedWithCustomError(c.escrow, "TooEarly");
    await c.arb.recordRulingOnly(0, 2);
    await settle();
    expect(await c.usdc.balanceOf(c.funder)).to.equal(U(97));
    await expect(settle()).to.be.revertedWithCustomError(c.escrow, "WrongStatus");
  });

  it("returns any fee overpayment", async () => {
    const c = await reported(false);
    const fee = await c.arb.FEE();
    await expect(c.escrow.connect(c.village).challenge(1, { value: fee * 5n })).to.changeEtherBalances(
      [c.village, c.arb],
      [-fee, fee]
    );
  });
});

describe("Permissions and limits", () => {
  it("only lets the right party act", async () => {
    const c = await loadFixture(deploy);
    await c.fund();
    const no = (p) => expect(p).to.be.revertedWithCustomError(c.escrow, "NotAllowed");
    await no(c.escrow.connect(c.stranger).sign(1, 4, H("guide")));
    await no(c.escrow.connect(c.village).cancel(1));
    await c.escrow.connect(c.village).sign(1, 4, H("guide"));
    await no(c.escrow.connect(c.funder).report(1, false, H("e"), ""));
    await no(c.escrow.connect(c.stranger).flagReview(1, ""));
    await c.escrow.connect(c.verifier).report(1, false, H("e"), "");
    await no(c.escrow.connect(c.funder).challenge(1, { value: 10n ** 15n }));
    await no(c.escrow.connect(c.stranger).rule(0, 1));
  });

  it("blocks late and underpaid challenges", async () => {
    const c = await reported(false);
    const go = (value) => c.escrow.connect(c.village).challenge(1, { value });
    await expect(go(1n)).to.be.revertedWithCustomError(c.escrow, "FeeTooLow");
    await time.increase(WINDOW + 1);
    await expect(go(10n ** 15n)).to.be.revertedWithCustomError(c.escrow, "TooLate");
  });

  it("cannot report before the season ends", async () => {
    const c = await loadFixture(deploy);
    const now = await time.latest();
    await c.escrow.connect(c.funder).fund(c.village, U(10), H("p"), "", now, now + 1000);
    await c.escrow.connect(c.village).sign(1, 4, H("guide"));
    const early = c.escrow.connect(c.verifier).report(1, true, H("e"), "");
    await expect(early).to.be.revertedWithCustomError(c.escrow, "TooEarly");
  });

  it("lets the funder cancel before signing, not after", async () => {
    const c = await loadFixture(deploy);
    await c.fund();
    await c.escrow.connect(c.funder).cancel(1);
    expect(await c.usdc.balanceOf(c.funder)).to.equal(U(100));
    await c.usdc.connect(c.funder).approve(c.escrow, U(10));
    await c.fund();
    await c.escrow.connect(c.village).sign(2, 4, H("guide"));
    await expect(c.escrow.connect(c.funder).cancel(2)).to.be.revertedWithCustomError(c.escrow, "WrongStatus");
  });

  it("returns the rest to the funder if the verifier goes silent", async () => {
    const c = await loadFixture(deploy);
    await c.fund();
    await c.escrow.connect(c.village).sign(1, 4, H("guide"));
    await expect(c.escrow.expire(1)).to.be.revertedWithCustomError(c.escrow, "TooEarly");
    await time.increase(30 * 86400 + 1);
    await c.escrow.expire(1);
    expect(await c.usdc.balanceOf(c.funder)).to.equal(U(97));
  });

  it("needs a residue plan and guide before the first payment", async () => {
    const c = await loadFixture(deploy);
    await c.fund();
    const v = c.escrow.connect(c.village);
    await expect(v.sign(1, 0, H("guide"))).to.be.revertedWithCustomError(c.escrow, "BadInput");
    await expect(v.sign(1, 4, ethers.ZeroHash)).to.be.revertedWithCustomError(c.escrow, "BadInput");
    await v.sign(1, 4, H("guide"));
    expect((await c.escrow.agreement(1)).plan).to.equal(4n);
  });

  it("a sensor flag moves no money and does not change the status", async () => {
    const c = await loadFixture(deploy);
    await c.fund();
    await c.escrow.connect(c.village).sign(1, 4, H("guide"));
    const flag = c.escrow.connect(c.verifier).flagReview(1, "sensor.json");
    await expect(flag).to.changeTokenBalance(c.usdc, c.escrow, 0);
    expect((await c.escrow.agreement(1)).status).to.equal(2n);
  });

  it("keeps two agreements separate", async () => {
    const c = await disputed(false);
    await c.fund();
    await c.arb.giveRuling(0, 1);
    expect(await c.usdc.balanceOf(c.escrow)).to.equal(U(10));
  });
});

describe("Certificate and market", () => {
  it("sells for USDC, retires, and then can never move", async () => {
    const c = await reported(true);
    await time.increase(WINDOW + 1);
    await c.escrow.finalize(1);
    await c.cert.connect(c.funder).approve(c.market, 1);
    await c.market.connect(c.funder).list(1, U(12));
    await c.usdc.connect(c.buyer).approve(c.market, U(12));
    const buy = (max) => c.market.connect(c.buyer).buy(1, max);
    await expect(buy(U(11))).to.be.revertedWithCustomError(c.market, "BadPrice");
    await expect(buy(U(12))).to.changeTokenBalances(c.usdc, [c.funder, c.buyer], [U(12), -U(12)]);
    await expect(c.cert.connect(c.funder).retire(1, "x")).to.be.revertedWithCustomError(c.cert, "NotOwner");
    await c.cert.connect(c.buyer).retire(1, "Demo Hotel");
    const move = c.cert.connect(c.buyer).transferFrom(c.buyer, c.funder, 1);
    await expect(move).to.be.revertedWithCustomError(c.cert, "AlreadyRetired");
  });

  it("only the escrow can issue", async () => {
    const c = await loadFixture(deploy);
    const issue = c.cert.issue(c.stranger, 1, H("p"), 1, 2, H("e"), "");
    await expect(issue).to.be.revertedWithCustomError(c.cert, "EscrowOnly");
  });
});
