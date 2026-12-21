import { describe, expect, it } from "vitest";

import { demoProfile } from "@/lib/demo-profile";

import { applyPublicFields, DEFAULT_PUBLIC_FIELDS } from "./fields";

const profile = () => {
  const demo = demoProfile();
  return { ...demo, basics: { ...demo.basics, phone: "+31 6 1234 5678", address: "12 Canal Street", dob: "1990-04-02", showAge: true } };
};

describe("Public fields", () => {
  it("hides the phone number and the street address unless the Owner allows them", () => {
    const { basics } = applyPublicFields(profile(), DEFAULT_PUBLIC_FIELDS);
    expect(basics.phone).toBe("");
    expect(basics.address).toBe("");
    // The other contact details stay.
    expect(basics.email).toBe(profile().basics.email);
    expect(basics.city).toBe(profile().basics.city);
    expect(basics.links).toEqual(profile().basics.links);
  });

  it("shows the phone number and street address once they're allowed", () => {
    const { basics } = applyPublicFields(profile(), { ...DEFAULT_PUBLIC_FIELDS, phone: true, address: true });
    expect(basics.phone).toBe("+31 6 1234 5678");
    expect(basics.address).toBe("12 Canal Street");
  });

  it("leaves out whichever of the email, location and links the Owner turns off", () => {
    const { basics } = applyPublicFields(profile(), { ...DEFAULT_PUBLIC_FIELDS, email: false, location: false, links: false });
    expect([basics.email, basics.city, basics.country, basics.links]).toEqual(["", "", "", []]);
  });

  it("never gives the date of birth or age, and keeps the rest of the profile", () => {
    const result = applyPublicFields(profile(), { email: true, phone: true, address: true, location: true, links: true });
    expect(result.basics.dob).toBe("");
    expect(result.basics.showAge).toBe(false);
    expect(result.basics.name).toBe(profile().basics.name);
    expect(result.experience).toEqual(profile().experience);
  });

  it("doesn't change the profile it's given", () => {
    const original = profile();
    applyPublicFields(original, DEFAULT_PUBLIC_FIELDS);
    expect(original.basics.phone).toBe("+31 6 1234 5678");
  });
});
