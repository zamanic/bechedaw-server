import { Router } from "express";
import {
  startCheckout,
  checkoutVerify,
  confirmStripePayment,
  getPaymentVerifyStatus,
  sslSuccess,
  sslFail,
  sslCancel,
  sslIpn,
  getPaymentHistory,
  downloadReceipt,
  manualMarkPaid,
} from "./controller.js";
import { verifyToken } from "../../middleware/verifyToken.js";

const router = Router();

router.post("/checkout", verifyToken, startCheckout);
router.post("/checkout-verify", verifyToken, checkoutVerify);
router.post("/stripe/confirm", verifyToken, confirmStripePayment);
router.get("/verify", verifyToken, getPaymentVerifyStatus);

router.post("/sslcommerz/success", sslSuccess);
router.post("/sslcommerz/fail", sslFail);
router.post("/sslcommerz/cancel", sslCancel);
router.post("/sslcommerz/ipn", sslIpn);

router.get("/history", verifyToken, getPaymentHistory);
router.get("/:orderId/receipt", verifyToken, downloadReceipt);
router.post("/mark-paid", verifyToken, manualMarkPaid);

export default router;
