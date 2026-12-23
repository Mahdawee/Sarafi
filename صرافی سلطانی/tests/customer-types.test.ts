import { describe, expect, it } from "vitest";
import { customerTypeLabel, customerTypeOptions, isRepCustomerType } from "../src/lib/customerTypes";

describe("نوعیت مشتری", () => {
  it("نمایندگی حواله‌جات با مقدار Mastersoft (branch) قابل انتخاب است", () => {
    const branch = customerTypeOptions().find((o) => o.value === "branch");
    expect(branch?.label).toContain("نمایندگی حواله‌جات");
    expect(customerTypeLabel("branch")).toContain("نمایندگی حواله‌جات");
  });

  it("نوعیت قدیمی rep و نوعیت‌های ناشناخته در ویرایش حفظ می‌شوند", () => {
    expect(customerTypeOptions("rep").map((o) => o.value)).toContain("rep");
    expect(customerTypeLabel("rep")).toContain("نمایندگی حواله‌جات");
    expect(customerTypeOptions("hakiki").map((o) => o.value)).toContain("hakiki");
    expect(customerTypeLabel("hakiki")).toBe("مشتری حقیقی");
  });

  it("پرچم is_customer با نوعیت نمایندگی هماهنگ می‌شود", () => {
    expect(isRepCustomerType("branch")).toBe(true);
    expect(isRepCustomerType("rep")).toBe(true);
    expect(isRepCustomerType("customer")).toBe(false);
    expect(isRepCustomerType(null)).toBe(false);
  });

  it("گزینه‌های پایه شامل مشتری، صرافی و بانک هستند", () => {
    const values = customerTypeOptions().map((o) => o.value);
    expect(values).toEqual(expect.arrayContaining(["customer", "sarafy", "bank", "branch"]));
  });
});
