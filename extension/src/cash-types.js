(function () {
  'use strict';

  window.__XTB_CASH_TYPES = `
    not_set deposit withdrawal close_trade correction interest tax_iftt swap rolling dividend
    rights_issue spinoff commission credit_in credit_out up_down_in up_down_out ib_commision
    management_fee success_fee ib_commission_external ib_system_commission rebate mirror_adj tax_ir
    fractional_shares transfer tax_rebate stock_purchase custody_fee stock_transfer_fee stamp_duty
    ptm_levy sec_fee stock_sell withholding_tax dividend_equivalent adjustment_fee
    stc_transfer_out_fee merger_acquisition certificate_of_deposit_fee inactivity_fee bonus rollover
    proxy_voting subaccount_transfer ro_tax coupon_payment purchase_of_bonds sale_of_bonds
    payment_at_maturity free_funds_interest free_funds_interest_tax social_reward issuance_fee
    dividend_confirmation_fee tender_offer_fee ike_tax ike_ppe_zus ike_deposit ike_withdrawal_full
    ike_withdrawal_partial ike_return_full ike_return_partial ike_cash_transfer_in
    ike_cash_transfer_out ike_transfer_out_fee isa_deposit isa_withdrawal isa_cash_transfer_in
    isa_cash_transfer_out isa_transfer_out_fee isa_tax stc_transfer_in_fee pea_tax pea_deposit
    pea_withdrawal_full pea_withdrawal_partial pea_return_full pea_return_partial
    pea_cash_transfer_in pea_cash_transfer_out pea_transfer_out_fee pea_social_charges
    option_bto_raw_premium option_bto_price_markup option_bto_conversion_markup
    option_stc_raw_premium option_stc_price_markup option_stc_conversion_markup
    option_settlement_value option_settlement_commission option_settlement_conversion_markup
    option_correction_cash cashback_ewallet dividend_from_foreign_company_on_pl_market
    tax_from_dividend_from_foreign_company_on_pl_market ikze_tax ikze_deposit ikze_withdrawal_full
    ikze_withdrawal_partial ikze_return_full ikze_cash_transfer_in ikze_cash_transfer_out
    ikze_transfer_out_fee cashback_ewallet_tax correction_commission correction_swap
    correction_rollover correction_profit crypto_purchase crypto_sale crypto_custody_fee
    crypto_commission crypto_correction global_kudos_deposit tbsz_deposit tbsz_withdrawal_full
    tbsz_withdrawal_partial tbsz_return_full tbsz_return_partial tbsz_cash_transfer_in
    tbsz_cash_transfer_out tbsz_transfer_out_fee crypto_purchase_omnibus crypto_sale_omnibus
    crypto_custody_fee_omnibus crypto_commission_omnibus crypto_correction_omnibus fiz_payout fiz_tax
    margin_loan_credit margin_loan_repayment margin_loan_interest_payment margin_loan_capitalization
    oki_deposit oki_withdrawal oki_cash_transfer_in oki_cash_transfer_out oki_transfer_out_fee
    margin_loan_interest_capitalization margin_loan_capitalization_credit stock_ipo_purchase
    avd_deposit avd_state_allowance_basic avd_state_allowance_child
    avd_state_allowance_young_professional avd_early_withdrawal_harmful avd_real_estate_withdrawal
    avd_monthly_payout avd_lump_sum_payout avd_small_pension_settlement avd_residual_capital_payout
    avd_cash_transfer_in avd_cash_transfer_out avd_transfer_out_fee avd_management_fee
    avd_state_benefits_return avd_tax_benefit_clawback avd_etf_fees_refund margin_loan_correction
    margin_loan_payment_correction tax_sftt
  `.trim().split(/\s+/);
})();
