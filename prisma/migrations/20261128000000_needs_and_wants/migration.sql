-- Needs and wants: spending categories are a need, a keeper (a want you keep on purpose) or
-- an extra (a want you'd cut first). A transaction can count differently from its category,
-- or be mixed: part need, the rest extra. Someone else can have paid for it.

-- AlterTable
ALTER TABLE "Category" ADD COLUMN     "kind" TEXT;

-- AlterTable
ALTER TABLE "Transaction" ADD COLUMN     "kind" TEXT,
ADD COLUMN     "needsAmount" DOUBLE PRECISION,
ADD COLUMN     "paidById" TEXT;

-- CreateIndex
CREATE INDEX "Transaction_paidById_idx" ON "Transaction"("paidById");

-- AddForeignKey
ALTER TABLE "Transaction" ADD CONSTRAINT "Transaction_paidById_fkey" FOREIGN KEY ("paidById") REFERENCES "Person"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- The built-in spending categories start as needs or extras (prisma/categories.mjs)
UPDATE "Category" SET "kind" = 'need' WHERE "key" IN (
    'rent', 'utilities', 'phone-internet', 'household', 'groceries', 'gas', 'car', 'rides',
    'health', 'personal-care', 'fees', 'taxes', 'education'
);
UPDATE "Category" SET "kind" = 'extra' WHERE "key" IN (
    'eating-out', 'coffee-snacks', 'shopping', 'subscriptions', 'fun', 'travel', 'gifts', 'friends', 'untracked-cash'
);

-- Spending categories you made yourself start as extras, to change on Manage
UPDATE "Category" SET "kind" = 'extra' WHERE "type" = 'expense' AND "key" IS NULL AND "kind" IS NULL;
