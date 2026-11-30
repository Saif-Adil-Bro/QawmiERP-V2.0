"use client";

import React, { useMemo, useState } from "react";
import { Printer, FileText, Users, FileSpreadsheet, ShieldCheck, Building2, UserCheck } from "lucide-react";
import PrintLetterpad from "@/app/components/PrintLetterpad";
import SafeLogo from "@/components/print/SafeLogo";
import { toBanglaNumber } from "@/lib/numberToBangla";
import { toDhakaDateString } from "@/lib/date-utils";
import type { PublicMadrasaInfo } from "@/lib/getMadrasaInfo";
import {
  BoardDefinition,
  BoardExamCentre,
  BoardExamDefinition,
  BoardFeePaymentRecord,
  BoardMarhala,
  BoardMarkazConfig,
  BoardStudentRegistration,
  MadrasaBoardDetails,
  computeBoardFeeSummary,
  filterRegistrationsForPrint,
} from "@/lib/board-exam";

type PrintDocType =
  | "registration_form"
  | "list_print"
  | "blank_form"
  | "consent_letter"
  | "markaz_admin_letter"
  | "ilhaq_application";

interface BoardPrintViewsProps {
  madrasaDetails: MadrasaBoardDetails;
  madrasaInfo: PublicMadrasaInfo | null;
  board: BoardDefinition | null;
  exam: BoardExamDefinition | null;
  marhala: BoardMarhala | null;
  centre: BoardExamCentre | null;
  markazConfig: BoardMarkazConfig | null;
  registrations: BoardStudentRegistration[];
  paymentRecord: BoardFeePaymentRecord | null;
  ilhaqCounts: {
    totalStudents: number;
    activeStudents: number;
    totalTeachers: number;
    classBreakdown: Array<{ class_id: string; class_name: string; student_count: number }>;
  };
}

export default function BoardPrintViews({
  madrasaDetails,
  madrasaInfo,
  board,
  exam,
  marhala,
  centre,
  markazConfig,
  registrations,
  paymentRecord,
  ilhaqCounts,
}: BoardPrintViewsProps) {
  const [docType, setDocType] = useState<PrintDocType>("registration_form");
  const [printMode, setPrintMode] = useState<"all" | "selected" | "range">("all");
  const [selectedIds, setSelectedIds] = useState<string[]>([]);
  const [fromSerial, setFromSerial] = useState<number>(1);
  const [toSerial, setToSerial] = useState<number>(Math.max(1, registrations.length));

  const sortedRegs = useMemo(
    () => [...registrations].sort((a, b) => a.serial_no - b.serial_no),
    [registrations]
  );

  const filteredForForm = useMemo(
    () =>
      filterRegistrationsForPrint(sortedRegs, {
        mode: printMode,
        selectedIds,
        fromSerial,
        toSerial,
      }),
    [sortedRegs, printMode, selectedIds, fromSerial, toSerial]
  );

  const feeSummary = useMemo(
    () => computeBoardFeeSummary(sortedRegs, markazConfig, paymentRecord),
    [sortedRegs, markazConfig, paymentRecord]
  );

  const toggleSelected = (id: string) => {
    setSelectedIds((prev) => (prev.includes(id) ? prev.filter((x) => x !== id) : [...prev, id]));
  };

  const todayBn = toBanglaNumber(toDhakaDateString().split("-").reverse().join("/"));
  const boardName = board?.name || "বেফাকুল মাদারিসিল আরাবিয়া বাংলাদেশ";
  const boardTitle = board?.title || "বাংলাদেশ কওমী মাদরাসা শিক্ষা বোর্ড";
  const boardAddress = board?.address || "";
  const madrasaNameBn = madrasaDetails.name_bn || madrasaInfo?.name || "মাদরাসা";
  const madrasaAddressBn = madrasaDetails.address_bn || madrasaInfo?.address || "";
  const ilhaqNo = madrasaDetails.ilhaq_no || madrasaInfo?.registration_no || "—";

  const letterpadMadrasaInfo = {
    id: madrasaInfo?.id,
    name: madrasaNameBn,
    address: madrasaAddressBn,
    phone: madrasaDetails.muhtamim_phone || madrasaInfo?.phone || "",
    registration_no: ilhaqNo,
    principal_name: madrasaDetails.muhtamim_name || madrasaInfo?.principal_name || "",
    principal_signature_url: madrasaInfo?.principal_signature_url,
    signature_url: madrasaInfo?.signature_url,
    prefix: madrasaInfo?.prefix,
  };

  const docCards: Array<{ id: PrintDocType; label: string; desc: string; icon: React.ComponentType<any> }> = [
    {
      id: "registration_form",
      label: "পরীক্ষার্থী নিবন্ধন ফরম",
      desc: "সকল, নির্বাচিত অথবা ক্রমিক রেঞ্জ অনুযায়ী প্রিন্ট",
      icon: FileText,
    },
    {
      id: "list_print",
      label: "নিবন্ধিত তালিকা ও বোর্ড ফি",
      desc: "মোট প্রদেয় বোর্ড ফি ও ক্রমিক তালিকা",
      icon: FileSpreadsheet,
    },
    {
      id: "blank_form",
      label: "খালি নিবন্ধন ফরম",
      desc: "হাতে পূরণের জন্য খালি A4 ফরম",
      icon: Users,
    },
    {
      id: "consent_letter",
      label: "সম্মতিপত্র",
      desc: "কেন্দ্রীয় পরীক্ষায় অংশগ্রহণের সম্মতিপত্র",
      icon: ShieldCheck,
    },
    {
      id: "markaz_admin_letter",
      label: "মারকায প্রশাসক/নেগরান নিয়োগপত্র",
      desc: "মারকায দায়িত্বশীল নিয়োগের চিঠি",
      icon: UserCheck,
    },
    {
      id: "ilhaq_application",
      label: "ইলহাক আবেদনপত্র",
      desc: "ছাত্র ও শিক্ষক সংখ্যা স্বয়ংক্রিয়ভাবে পূরণকৃত",
      icon: Building2,
    },
  ];

  const renderRegistrationFormCard = (reg: BoardStudentRegistration | null, index: number) => (
    <div
      key={reg ? reg.id : `blank-${index}`}
      className="bg-white border-2 border-slate-800 rounded-lg p-6 mb-6 print:mb-0 print:border-slate-900 print:rounded-none print:break-after-page text-slate-900"
    >
      {/* Board Header */}
      <div className="flex items-center justify-between border-b-2 border-slate-800 pb-3 mb-4 gap-4">
        <div className="w-16 h-16 flex items-center justify-center shrink-0">
          {board?.logo_url ? (
            <SafeLogo src={board.logo_url} alt={boardName} className="w-14 h-14 object-contain" />
          ) : (
            <div className="w-14 h-14 rounded-full border-2 border-emerald-800 flex items-center justify-center text-xs font-bold text-emerald-900 text-center leading-tight">
              বোর্ড
            </div>
          )}
        </div>
        <div className="text-center flex-1">
          <p className="text-xs font-semibold text-emerald-900">بسم الله الرحمن الرحيم</p>
          <h2 className="text-lg font-extrabold tracking-tight">{boardName}</h2>
          {boardTitle && <p className="text-xs font-medium text-slate-700">{boardTitle}</p>}
          {boardAddress && <p className="text-[11px] text-slate-600">{boardAddress}</p>}
          <div className="mt-1.5 inline-block px-3 py-0.5 bg-slate-900 text-white text-xs font-bold rounded">
            কেন্দ্রীয় পরীক্ষা পরীক্ষার্থী নিবন্ধন ফরম {reg ? "" : "(খালি ফরম)"}
          </div>
        </div>
        {/* Passport Photo Box */}
        <div className="w-24 h-28 border border-dashed border-slate-600 rounded flex flex-col items-center justify-center text-[10px] text-slate-500 shrink-0 overflow-hidden bg-slate-50">
          {reg?.photo_url ? (
            <img src={reg.photo_url} alt={reg.student_name_bn} className="w-full h-full object-cover" />
          ) : (
            <>
              <span>পাসপোর্ট সাইজ</span>
              <span>ছবি (১ কপি)</span>
            </>
          )}
        </div>
      </div>

      {/* Exam / Madrasa / Markaz Meta */}
      <div className="grid grid-cols-2 sm:grid-cols-4 gap-2 text-xs mb-4 bg-slate-50 p-3 rounded border border-slate-300">
        <div>
          <span className="text-slate-500 block text-[10px]">পরীক্ষার নাম</span>
          <span className="font-bold">{exam?.exam_name || "................................"}</span>
        </div>
        <div>
          <span className="text-slate-500 block text-[10px]">সেশন / শিক্ষাবর্ষ</span>
          <span className="font-bold">
            {[exam?.year_hijri && `${exam.year_hijri} হিজরি`, exam?.year_gregorian && `${exam.year_gregorian} খ্রি.`]
              .filter(Boolean)
              .join(" / ") || exam?.session_label || "................"}
          </span>
        </div>
        <div>
          <span className="text-slate-500 block text-[10px]">মারহালা</span>
          <span className="font-bold">
            {marhala ? `${marhala.name_bn}${marhala.name_ar ? ` (${marhala.name_ar})` : ""}` : "................"}
          </span>
        </div>
        <div>
          <span className="text-slate-500 block text-[10px]">ক্রমিক নম্বর ও ধরন</span>
          <span className="font-bold">
            {reg
              ? `ক্রমিক: ${toBanglaNumber(reg.serial_no)} (${reg.examinee_type === "IRREGULAR" ? "অনিয়মিত" : "নিয়মিত"})`
              : "ক্রমিক: ........ (নিয়মিত / অনিয়মিত)"}
          </span>
        </div>
        <div className="col-span-2">
          <span className="text-slate-500 block text-[10px]">মাদরাসার নাম ও ইলহাক নম্বর</span>
          <span className="font-bold">
            {madrasaNameBn} (ইলহাক নং: {ilhaqNo})
          </span>
        </div>
        <div className="col-span-2">
          <span className="text-slate-500 block text-[10px]">পরীক্ষা কেন্দ্র (মারকায)</span>
          <span className="font-bold">
            {centre ? `${centre.centre_name}${centre.centre_code ? ` [${centre.centre_code}]` : ""}` : "................................"}
          </span>
        </div>
      </div>

      {/* Exact Identity Table (Bangla, Arabic, English) */}
      <table className="w-full border-collapse border border-slate-700 text-xs mb-4">
        <thead>
          <tr className="bg-slate-100">
            <th className="border border-slate-700 px-2.5 py-1.5 text-left w-1/4">বিবরণ</th>
            <th className="border border-slate-700 px-2.5 py-1.5 text-left w-1/4">বাংলায়</th>
            <th className="border border-slate-700 px-2.5 py-1.5 text-left w-1/4">ইংরেজিতে (Birth Reg / NID অনুযায়ী)</th>
            <th className="border border-slate-700 px-2.5 py-1.5 text-right w-1/4" dir="rtl">
              بالعربية
            </th>
          </tr>
        </thead>
        <tbody>
          <tr>
            <td className="border border-slate-700 px-2.5 py-2 font-semibold bg-slate-50">পরীক্ষার্থীর নাম</td>
            <td className="border border-slate-700 px-2.5 py-2 font-medium">{reg?.student_name_bn || ""}</td>
            <td className="border border-slate-700 px-2.5 py-2 font-mono">{reg?.student_name_en || ""}</td>
            <td className="border border-slate-700 px-2.5 py-2 text-right font-semibold" dir="rtl">
              {reg?.student_name_ar || ""}
            </td>
          </tr>
          <tr>
            <td className="border border-slate-700 px-2.5 py-2 font-semibold bg-slate-50">পিতার নাম</td>
            <td className="border border-slate-700 px-2.5 py-2">{reg?.father_name_bn || ""}</td>
            <td className="border border-slate-700 px-2.5 py-2 font-mono">{reg?.father_name_en || ""}</td>
            <td className="border border-slate-700 px-2.5 py-2 text-right" dir="rtl">
              {reg?.father_name_ar || ""}
            </td>
          </tr>
          <tr>
            <td className="border border-slate-700 px-2.5 py-2 font-semibold bg-slate-50">মাতার নাম</td>
            <td className="border border-slate-700 px-2.5 py-2">{reg?.mother_name_bn || ""}</td>
            <td className="border border-slate-700 px-2.5 py-2 font-mono">{reg?.mother_name_en || ""}</td>
            <td className="border border-slate-700 px-2.5 py-2 text-right" dir="rtl">
              {reg?.mother_name_ar || ""}
            </td>
          </tr>
        </tbody>
      </table>

      {/* Birth Registration, DOB, Address, Previous Roll */}
      <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5 text-xs mb-5">
        <div className="border border-slate-400 rounded p-2">
          <span className="text-slate-500 text-[10px] block">১৭ সংখ্যার জন্ম নিবন্ধন নম্বর (Birth Registration No.)</span>
          <span className="font-mono font-bold text-sm tracking-wider">{reg?.birth_reg_no || "___________________________"}</span>
        </div>
        <div className="border border-slate-400 rounded p-2">
          <span className="text-slate-500 text-[10px] block">জন্ম তারিখ (Date of Birth)</span>
          <span className="font-mono font-bold text-sm">{reg?.date_of_birth || "____ / ____ / ________"}</span>
        </div>
        <div className="border border-slate-400 rounded p-2">
          <span className="text-slate-500 text-[10px] block">মাদরাসার শিক্ষার্থী আইডি ও জামাত</span>
          <span className="font-medium">
            {reg ? `${reg.student_code || "—"} | ${reg.class_name || "—"}` : "আইডি: ............ | জামাত: ............"}
          </span>
        </div>
        <div className="border border-slate-400 rounded p-2">
          <span className="text-slate-500 text-[10px] block">অভিভাবকের মোবাইল ও পূর্ববর্তী বোর্ড রোল (প্রযোজ্য ক্ষেত্রে)</span>
          <span className="font-medium">
            {reg
              ? `${reg.guardian_phone || "—"} ${reg.previous_board_roll ? `| পূর্ব রোল: ${reg.previous_board_roll}` : ""}`
              : "মোবাইল: .................. | পূর্ব রোল: ............"}
          </span>
        </div>
        <div className="border border-slate-400 rounded p-2 sm:col-span-2">
          <span className="text-slate-500 text-[10px] block">স্থায়ী ঠিকানা</span>
          <span>{reg?.permanent_address || "................................................................................................"}</span>
        </div>
      </div>

      {/* Undertaking & Signatures */}
      <p className="text-[11px] text-slate-700 leading-relaxed mb-8">
        অঙ্গীকারনামা: উপরে প্রদত্ত নাম (বাংলা, আরবি ও ইংরেজি), জন্ম তারিখ এবং ১৭ সংখ্যার জন্ম নিবন্ধন নম্বর শিক্ষার্থীর মূল
        জন্ম নিবন্ধন / এনআইডি সনদ অনুযায়ী যাচাইপূর্বক লিপিবদ্ধ করা হয়েছে।
      </p>

      <div className="grid grid-cols-3 gap-6 pt-4 text-center text-xs">
        <div>
          <div className="border-t border-slate-700 pt-1 font-semibold">পরীক্ষার্থীর স্বাক্ষর</div>
        </div>
        <div>
          <div className="border-t border-slate-700 pt-1 font-semibold">নাযিমে তা&apos;লীমাতের স্বাক্ষর</div>
          {madrasaDetails.nazim_name && <div className="text-[10px] text-slate-600">{madrasaDetails.nazim_name}</div>}
        </div>
        <div>
          <div className="border-t border-slate-700 pt-1 font-semibold">মুহতামিমের স্বাক্ষর ও সিল</div>
          {madrasaDetails.muhtamim_name && <div className="text-[10px] text-slate-600">{madrasaDetails.muhtamim_name}</div>}
        </div>
      </div>
    </div>
  );

  return (
    <div className="space-y-5">
      {/* Document Type Selector (hidden on print) */}
      <div className="print:hidden space-y-4">
        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-3">
          {docCards.map((card) => {
            const Icon = card.icon;
            const active = docType === card.id;
            return (
              <button
                key={card.id}
                type="button"
                onClick={() => setDocType(card.id)}
                className={`text-left p-3.5 rounded-xl border transition cursor-pointer flex items-start gap-3 ${
                  active
                    ? "bg-emerald-50 border-emerald-500 ring-1 ring-emerald-500 text-emerald-950"
                    : "bg-white border-slate-200 hover:border-slate-300 text-slate-800"
                }`}
              >
                <div
                  className={`p-2 rounded-lg shrink-0 ${
                    active ? "bg-emerald-600 text-white" : "bg-slate-100 text-slate-600"
                  }`}
                >
                  <Icon className="w-4 h-4" />
                </div>
                <div className="min-w-0">
                  <div className="font-bold text-sm">{card.label}</div>
                  <div className="text-xs text-slate-500 mt-0.5">{card.desc}</div>
                </div>
              </button>
            );
          })}
        </div>

        {/* Range / Selection Controls for Examinee Registration Form */}
        {docType === "registration_form" && (
          <div className="bg-slate-50 border border-slate-200 rounded-xl p-4 space-y-3">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div className="flex flex-wrap items-center gap-2 text-xs">
                <span className="font-bold text-slate-700">প্রিন্ট নির্বাচন:</span>
                {(
                  [
                    { id: "all", label: `সবাই (${toBanglaNumber(sortedRegs.length)} জন)` },
                    { id: "range", label: "ক্রমিক রেঞ্জ (From–To)" },
                    { id: "selected", label: `নির্বাচিত (${toBanglaNumber(selectedIds.length)} জন)` },
                  ] as const
                ).map((opt) => (
                  <button
                    key={opt.id}
                    type="button"
                    onClick={() => setPrintMode(opt.id)}
                    className={`px-3 py-1.5 rounded-lg font-semibold border cursor-pointer ${
                      printMode === opt.id
                        ? "bg-emerald-600 text-white border-emerald-600"
                        : "bg-white text-slate-700 border-slate-300 hover:bg-slate-100"
                    }`}
                  >
                    {opt.label}
                  </button>
                ))}
              </div>

              <button
                type="button"
                onClick={() => window.print()}
                disabled={filteredForForm.length === 0}
                className="inline-flex items-center gap-2 px-4 py-2 rounded-xl bg-emerald-600 hover:bg-emerald-700 disabled:opacity-50 text-white text-xs font-bold shadow-sm cursor-pointer"
              >
                <Printer className="w-4 h-4" />
                প্রিন্ট করুন ({toBanglaNumber(filteredForForm.length)} টি ফরম)
              </button>
            </div>

            {printMode === "range" && (
              <div className="flex flex-wrap items-center gap-3 text-xs pt-1">
                <label className="flex items-center gap-1.5">
                  <span className="font-semibold text-slate-700">শুরু ক্রমিক:</span>
                  <input
                    type="number"
                    min={1}
                    max={Math.max(1, sortedRegs.length)}
                    value={fromSerial}
                    onChange={(e) => setFromSerial(Math.max(1, Number(e.target.value) || 1))}
                    className="w-20 px-2 py-1 border border-slate-300 rounded-lg bg-white"
                  />
                </label>
                <label className="flex items-center gap-1.5">
                  <span className="font-semibold text-slate-700">শেষ ক্রমিক:</span>
                  <input
                    type="number"
                    min={1}
                    max={Math.max(1, sortedRegs.length)}
                    value={toSerial}
                    onChange={(e) => setToSerial(Math.max(1, Number(e.target.value) || 1))}
                    className="w-20 px-2 py-1 border border-slate-300 rounded-lg bg-white"
                  />
                </label>
              </div>
            )}

            {printMode === "selected" && sortedRegs.length > 0 && (
              <div className="max-h-40 overflow-y-auto grid grid-cols-1 sm:grid-cols-2 md:grid-cols-3 gap-2 pt-1">
                {sortedRegs.map((r) => (
                  <label
                    key={r.id}
                    className="flex items-center gap-2 text-xs bg-white px-2.5 py-1.5 rounded-lg border border-slate-200 cursor-pointer"
                  >
                    <input
                      type="checkbox"
                      checked={selectedIds.includes(r.id)}
                      onChange={() => toggleSelected(r.id)}
                    />
                    <span className="font-mono font-bold text-emerald-700">#{r.serial_no}</span>
                    <span className="truncate">{r.student_name_bn || r.student_name_en}</span>
                  </label>
                ))}
              </div>
            )}
          </div>
        )}

        {docType !== "registration_form" && (
          <div className="flex justify-end">
            <button
              type="button"
              onClick={() => window.print()}
              className="inline-flex items-center gap-2 px-4 py-2 rounded-xl bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-bold shadow-sm cursor-pointer"
            >
              <Printer className="w-4 h-4" />
              এই নথিটি প্রিন্ট / PDF সেভ করুন
            </button>
          </div>
        )}
      </div>

      {/* Printable Preview Area */}
      <div className="print:p-0">
        {docType === "registration_form" && (
          <div>
            {filteredForForm.length === 0 ? (
              <div className="bg-amber-50 border border-amber-200 rounded-xl p-6 text-center text-sm text-amber-900">
                প্রিন্ট করার জন্য কোনো নিবন্ধিত পরীক্ষার্থী নির্বাচিত নেই।
              </div>
            ) : (
              filteredForForm.map((reg, idx) => renderRegistrationFormCard(reg, idx))
            )}
          </div>
        )}

        {docType === "blank_form" && renderRegistrationFormCard(null, 0)}

        {docType === "list_print" && (
          <PrintLetterpad
            madrasaInfo={letterpadMadrasaInfo}
            logoUrl={madrasaInfo?.logo_url}
            title="বোর্ড পরীক্ষার্থী নিবন্ধন তালিকা ও বোর্ড ফি বিবরণী"
            defaultOrientation="landscape"
          >
            <div className="space-y-4 text-slate-900">
              <div className="text-center border-b border-slate-300 pb-3">
                <div className="text-sm font-bold text-emerald-900">{boardName}</div>
                <h3 className="text-base font-extrabold mt-0.5">
                  কেন্দ্রীয় পরীক্ষা নিবন্ধিত পরীক্ষার্থীর তালিকা ও বোর্ড ফি বিবরণী
                </h3>
                <p className="text-xs text-slate-600 mt-1">
                  পরীক্ষা: <strong>{exam?.exam_name || "—"}</strong> | মারহালা:{" "}
                  <strong>{marhala?.name_bn || "—"}</strong> | মারকায:{" "}
                  <strong>{centre?.centre_name || "—"}</strong> | ইলহাক নং: <strong>{ilhaqNo}</strong>
                </p>
              </div>

              <table className="w-full border-collapse border border-slate-700 text-xs">
                <thead>
                  <tr className="bg-slate-100">
                    <th className="border border-slate-700 px-2 py-1.5 text-center">ক্রমিক</th>
                    <th className="border border-slate-700 px-2 py-1.5 text-left">পরীক্ষার্থীর নাম (বাংলা / ইংরেজি / আরবি)</th>
                    <th className="border border-slate-700 px-2 py-1.5 text-left">পিতার নাম</th>
                    <th className="border border-slate-700 px-2 py-1.5 text-center">জন্ম তারিখ ও ১৭ সংখ্যার জন্ম নিবন্ধন</th>
                    <th className="border border-slate-700 px-2 py-1.5 text-center">ধরন</th>
                    <th className="border border-slate-700 px-2 py-1.5 text-right">বোর্ড ফি (৳)</th>
                  </tr>
                </thead>
                <tbody>
                  {sortedRegs.length === 0 ? (
                    <tr>
                      <td colSpan={6} className="border border-slate-700 px-3 py-6 text-center text-slate-500">
                        এই পরীক্ষা ও মারহালায় কোনো নিবন্ধিত পরীক্ষার্থী নেই।
                      </td>
                    </tr>
                  ) : (
                    sortedRegs.map((r) => (
                      <tr key={r.id}>
                        <td className="border border-slate-700 px-2 py-1.5 text-center font-bold">
                          {toBanglaNumber(r.serial_no)}
                        </td>
                        <td className="border border-slate-700 px-2 py-1.5">
                          <div className="font-bold">{r.student_name_bn || "—"}</div>
                          {r.student_name_en && <div className="font-mono text-[11px] text-slate-700">{r.student_name_en}</div>}
                          {r.student_name_ar && (
                            <div className="text-[11px] text-slate-700" dir="rtl">
                              {r.student_name_ar}
                            </div>
                          )}
                        </td>
                        <td className="border border-slate-700 px-2 py-1.5">
                          <div>{r.father_name_bn || "—"}</div>
                          {r.father_name_en && <div className="font-mono text-[10px] text-slate-600">{r.father_name_en}</div>}
                        </td>
                        <td className="border border-slate-700 px-2 py-1.5 text-center font-mono text-[11px]">
                          <div>{r.date_of_birth || "—"}</div>
                          <div>{r.birth_reg_no || "—"}</div>
                        </td>
                        <td className="border border-slate-700 px-2 py-1.5 text-center">
                          {r.examinee_type === "IRREGULAR" ? "অনিয়মিত" : "নিয়মিত"}
                        </td>
                        <td className="border border-slate-700 px-2 py-1.5 text-right font-semibold">
                          ৳{toBanglaNumber(feeSummary.feePerExaminee)}
                        </td>
                      </tr>
                    ))
                  )}
                </tbody>
                <tfoot>
                  <tr className="bg-emerald-50 font-extrabold text-sm">
                    <td colSpan={5} className="border border-slate-700 px-3 py-2 text-right">
                      মোট পরীক্ষার্থী: {toBanglaNumber(feeSummary.examineeCount)} জন × ৳{toBanglaNumber(feeSummary.feePerExaminee)} = বোর্ডে মোট প্রদেয় ফি:
                    </td>
                    <td className="border border-slate-700 px-3 py-2 text-right text-emerald-900">
                      ৳{toBanglaNumber(feeSummary.totalPayable)}
                    </td>
                  </tr>
                </tfoot>
              </table>

              {/* Manual Payment Reference Box */}
              <div className="flex flex-wrap items-center justify-between gap-3 bg-slate-50 border border-slate-300 rounded p-3 text-xs">
                <div>
                  <span className="text-slate-600">বোর্ডে পরিশোধের অবস্থা: </span>
                  <strong className="text-slate-900">
                    {feeSummary.paymentStatus === "paid"
                      ? "পরিশোধিত"
                      : feeSummary.paymentStatus === "partial"
                      ? "আংশিক পরিশোধিত"
                      : "অপরিশোধিত"}
                  </strong>
                  {paymentRecord?.receipt_ref && (
                    <span className="ml-3">
                      রসিদ / রেফারেন্স: <strong className="font-mono">{paymentRecord.receipt_ref}</strong>
                    </span>
                  )}
                  {paymentRecord?.payment_date && (
                    <span className="ml-3">তারিখ: {paymentRecord.payment_date}</span>
                  )}
                </div>
                <div>
                  পরিশোধিত: <strong>৳{toBanglaNumber(feeSummary.paidAmount)}</strong> | বকেয়া:{" "}
                  <strong>৳{toBanglaNumber(feeSummary.dueToBoard)}</strong>
                </div>
              </div>

              <div className="grid grid-cols-2 gap-12 pt-10 text-center text-xs">
                <div>
                  <div className="border-t border-slate-700 pt-1 font-semibold">নাযিমে তা&apos;লীমাত</div>
                  {madrasaDetails.nazim_name && <div className="text-[11px] text-slate-600">{madrasaDetails.nazim_name}</div>}
                </div>
                <div>
                  <div className="border-t border-slate-700 pt-1 font-semibold">মুহতামিমের স্বাক্ষর ও সিল</div>
                  {madrasaDetails.muhtamim_name && <div className="text-[11px] text-slate-600">{madrasaDetails.muhtamim_name}</div>}
                </div>
              </div>
            </div>
          </PrintLetterpad>
        )}

        {docType === "consent_letter" && (
          <PrintLetterpad
            madrasaInfo={letterpadMadrasaInfo}
            logoUrl={madrasaInfo?.logo_url}
            title="কেন্দ্রীয় বোর্ড পরীক্ষা সম্মতিপত্র"
          >
            <div className="space-y-5 text-sm leading-relaxed text-slate-900 px-2">
              <div className="flex justify-between text-xs text-slate-600">
                <span>ইলহাক নম্বর: <strong>{ilhaqNo}</strong></span>
                <span>তারিখ: <strong>{todayBn}</strong></span>
              </div>

              <div className="space-y-0.5">
                <p>বরাবর,</p>
                <p className="font-bold">পরীক্ষা নিয়ন্ত্রক / মহাপরিচালক</p>
                <p className="font-bold">{boardName}</p>
                {boardAddress && <p className="text-xs text-slate-700">{boardAddress}</p>}
              </div>

              <p className="font-bold underline">
                বিষয়: {exam?.exam_name || "কেন্দ্রীয় বোর্ড পরীক্ষা"} ({marhala?.name_bn || "নির্ধারিত মারহালা"})-এ অংশগ্রহণের সম্মতিপত্র।
              </p>

              <p>মহোদয়,</p>
              <p>
                বিনীত নিবেদন এই যে, আমাদের প্রতিষ্ঠান <strong>{madrasaNameBn}</strong> (ইলহাক নম্বর: <strong>{ilhaqNo}</strong>,
                ঠিকানা: {madrasaAddressBn || "—"}) হতে আসন্ন <strong>{exam?.exam_name || "কেন্দ্রীয় বোর্ড পরীক্ষা"}</strong>-এর{" "}
                <strong>{marhala?.name_bn || "সংশ্লিষ্ট মারহালা"}</strong> মারহালায় মোট{" "}
                <strong>{toBanglaNumber(sortedRegs.length)}</strong> জন পরীক্ষার্থী নির্ধারিত মারকায{" "}
                <strong>{centre?.centre_name || "নির্ধারিত কেন্দ্র"}</strong>-এ অংশগ্রহণ করতে ইচ্ছুক।
              </p>
              <p>
                আমরা অঙ্গীকার করছি যে, পরীক্ষার্থীদের নিবন্ধন তথ্য (বাংলা, আরবি ও ইংরেজি নাম, জন্ম তারিখ ও জন্ম নিবন্ধন নম্বর)
                সঠিকভাবে যাচাই করা হয়েছে এবং বোর্ডের সকল পরীক্ষা-বিধি ও শৃঙ্খলা মেনে চলতে আমাদের প্রতিষ্ঠান সম্পূর্ণ সম্মত রয়েছে।
              </p>

              <p>অতএব, উক্ত পরীক্ষার্থীদের কেন্দ্রীয় পরীক্ষায় অংশগ্রহণের সদয় অনুমতি প্রদানের অনুরোধ রইল।</p>

              <div className="pt-12 flex justify-end">
                <div className="text-center w-56">
                  <div className="border-t border-slate-800 pt-1.5 font-bold">মুহতামিমের স্বাক্ষর ও সিল</div>
                  <div className="text-xs">{madrasaDetails.muhtamim_name || madrasaNameBn}</div>
                  {madrasaDetails.muhtamim_phone && (
                    <div className="text-xs text-slate-600">মোবাইল: {madrasaDetails.muhtamim_phone}</div>
                  )}
                </div>
              </div>
            </div>
          </PrintLetterpad>
        )}

        {docType === "markaz_admin_letter" && (
          <PrintLetterpad
            madrasaInfo={letterpadMadrasaInfo}
            logoUrl={madrasaInfo?.logo_url}
            title="মারকায প্রশাসক / নেগরান নিয়োগপত্র"
          >
            <div className="space-y-5 text-sm leading-relaxed text-slate-900 px-2">
              <div className="flex justify-between text-xs text-slate-600">
                <span>ইলহাক নম্বর: <strong>{ilhaqNo}</strong></span>
                <span>তারিখ: <strong>{todayBn}</strong></span>
              </div>

              <div className="text-center">
                <h3 className="text-base font-extrabold underline">মারকায দায়িত্বশীল / নেগরান নিয়োগ ও প্রত্যয়নপত্র</h3>
                <p className="text-xs text-slate-600 mt-0.5">{boardName}</p>
              </div>

              <div className="bg-slate-50 border border-slate-300 rounded-lg p-4 text-xs grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                <div>
                  <span className="text-slate-500 block">পরীক্ষার নাম</span>
                  <strong>{exam?.exam_name || "—"}</strong>
                </div>
                <div>
                  <span className="text-slate-500 block">মারহালা</span>
                  <strong>{marhala?.name_bn || "—"}</strong>
                </div>
                <div>
                  <span className="text-slate-500 block">পরীক্ষা কেন্দ্র (মারকায)</span>
                  <strong>{centre?.centre_name || "—"} {centre?.centre_code ? `(${centre.centre_code})` : ""}</strong>
                </div>
                <div>
                  <span className="text-slate-500 block">নিবন্ধিত পরীক্ষার্থী সংখ্যা</span>
                  <strong>{toBanglaNumber(sortedRegs.length)} জন</strong>
                </div>
                <div>
                  <span className="text-slate-500 block">মনোনীত মারকায প্রশাসক / নেগরান</span>
                  <strong>{markazConfig?.markaz_admin_name || centre?.superintendent_name || "........................"}</strong>
                </div>
                <div>
                  <span className="text-slate-500 block">পদবি ও মোবাইল</span>
                  <strong>
                    {markazConfig?.markaz_admin_designation || "মারকায দায়িত্বশীল"} |{" "}
                    {markazConfig?.markaz_admin_phone || centre?.superintendent_phone || "........................"}
                  </strong>
                </div>
              </div>

              <p>
                এতদ্বারা জানানো যাচ্ছে যে, <strong>{boardName}</strong>-এর অধীনে অনুষ্ঠিতব্য{" "}
                <strong>{exam?.exam_name || "কেন্দ্রীয় বোর্ড পরীক্ষা"}</strong>-এর{" "}
                <strong>{marhala?.name_bn || "নির্ধারিত মারহালা"}</strong> মারহালার পরীক্ষার্থীদের সার্বিক তত্ত্বাবধান ও
                মারকায পরিচালনার জন্য জনাব{" "}
                <strong>{markazConfig?.markaz_admin_name || centre?.superintendent_name || "........................"}</strong>-কে
                আমাদের প্রতিষ্ঠানের পক্ষ হতে দায়িত্ব প্রদান / মনোনয়ন করা হলো।
              </p>
              <p>
                তিনি বোর্ডের নীতিমালা অনুযায়ী পরীক্ষা পরিচালনা, উপস্থিতি নিশ্চিতকরণ এবং বোর্ড-সংশ্লিষ্ট সকল দাপ্তরিক
                যোগাযোগ সম্পাদনে দায়িত্বশীল থাকবেন।
              </p>

              <div className="pt-12 grid grid-cols-2 gap-10 text-center text-xs">
                <div>
                  <div className="border-t border-slate-800 pt-1.5 font-bold">মনোনীত দায়িত্বশীলের স্বাক্ষর</div>
                </div>
                <div>
                  <div className="border-t border-slate-800 pt-1.5 font-bold">মুহতামিমের স্বাক্ষর ও সিল</div>
                  <div>{madrasaDetails.muhtamim_name || madrasaNameBn}</div>
                </div>
              </div>
            </div>
          </PrintLetterpad>
        )}

        {docType === "ilhaq_application" && (
          <PrintLetterpad
            madrasaInfo={letterpadMadrasaInfo}
            logoUrl={madrasaInfo?.logo_url}
            title="বোর্ড ইলহাক (অন্তর্ভুক্তি) আবেদনপত্র"
          >
            <div className="space-y-4 text-xs leading-relaxed text-slate-900 px-1">
              <div className="text-center border-b border-slate-300 pb-2">
                <div className="font-bold text-emerald-900 text-sm">{boardName}</div>
                <h3 className="text-base font-extrabold mt-0.5">মাদরাসা ইলহাক / অন্তর্ভুক্তি নবায়ন আবেদন ফরম</h3>
                {boardAddress && <div className="text-[11px] text-slate-600">{boardAddress}</div>}
              </div>

              <table className="w-full border-collapse border border-slate-700 text-xs">
                <tbody>
                  <tr>
                    <td className="border border-slate-700 px-2.5 py-1.5 font-bold bg-slate-50 w-1/3">মাদরাসার নাম (বাংলায়)</td>
                    <td className="border border-slate-700 px-2.5 py-1.5 font-semibold">{madrasaNameBn}</td>
                  </tr>
                  <tr>
                    <td className="border border-slate-700 px-2.5 py-1.5 font-bold bg-slate-50">মাদরাসার নাম (আরবিতে)</td>
                    <td className="border border-slate-700 px-2.5 py-1.5 text-right font-semibold" dir="rtl">
                      {madrasaDetails.name_ar || "—"}
                    </td>
                  </tr>
                  <tr>
                    <td className="border border-slate-700 px-2.5 py-1.5 font-bold bg-slate-50">মাদরাসার ঠিকানা (বাংলায়)</td>
                    <td className="border border-slate-700 px-2.5 py-1.5">{madrasaAddressBn || "—"}</td>
                  </tr>
                  <tr>
                    <td className="border border-slate-700 px-2.5 py-1.5 font-bold bg-slate-50">মাদরাসার ঠিকানা (আরবিতে)</td>
                    <td className="border border-slate-700 px-2.5 py-1.5 text-right" dir="rtl">
                      {madrasaDetails.address_ar || "—"}
                    </td>
                  </tr>
                  <tr>
                    <td className="border border-slate-700 px-2.5 py-1.5 font-bold bg-slate-50">বিদ্যমান ইলহাক নম্বর (যদি থাকে)</td>
                    <td className="border border-slate-700 px-2.5 py-1.5 font-mono font-bold">{ilhaqNo}</td>
                  </tr>
                  <tr>
                    <td className="border border-slate-700 px-2.5 py-1.5 font-bold bg-slate-50">মাদরাসার ধরন ও প্রতিষ্ঠা সন</td>
                    <td className="border border-slate-700 px-2.5 py-1.5">
                      {madrasaDetails.madrasa_type === "GIRLS"
                        ? "বালিকা মাদরাসা"
                        : madrasaDetails.madrasa_type === "BOTH"
                        ? "বালক ও বালিকা শাখা"
                        : "বালক মাদরাসা"}{" "}
                      | প্রতিষ্ঠা সন: {madrasaDetails.established_year || madrasaInfo?.established_year || "—"}
                    </td>
                  </tr>
                  <tr>
                    <td className="border border-slate-700 px-2.5 py-1.5 font-bold bg-slate-50">মুহতামিমের নাম ও মোবাইল</td>
                    <td className="border border-slate-700 px-2.5 py-1.5">
                      {madrasaDetails.muhtamim_name || "—"} ({madrasaDetails.muhtamim_phone || "—"})
                    </td>
                  </tr>
                  <tr>
                    <td className="border border-slate-700 px-2.5 py-1.5 font-bold bg-slate-50">নাযিমে তা&apos;লীমাতের নাম ও মোবাইল</td>
                    <td className="border border-slate-700 px-2.5 py-1.5">
                      {madrasaDetails.nazim_name || "—"} ({madrasaDetails.nazim_phone || "—"})
                    </td>
                  </tr>
                </tbody>
              </table>

              {/* Auto-filled Student + Teacher Counts from QawmiERP */}
              <div className="space-y-2">
                <h4 className="font-bold text-emerald-950">
                  শিক্ষার্থী ও শিক্ষক পরিসংখ্যান (সফটওয়্যার থেকে স্বয়ংক্রিয়ভাবে পূরণকৃত)
                </h4>
                <div className="grid grid-cols-3 gap-2 text-center">
                  <div className="border border-slate-400 rounded p-2 bg-emerald-50/50">
                    <div className="text-[11px] text-slate-600">মোট সক্রিয় শিক্ষার্থী</div>
                    <div className="text-lg font-extrabold text-emerald-900">
                      {toBanglaNumber(ilhaqCounts.activeStudents)} জন
                    </div>
                  </div>
                  <div className="border border-slate-400 rounded p-2 bg-blue-50/50">
                    <div className="text-[11px] text-slate-600">মোট শিক্ষক ও স্টাফ</div>
                    <div className="text-lg font-extrabold text-blue-900">
                      {toBanglaNumber(ilhaqCounts.totalTeachers)} জন
                    </div>
                  </div>
                  <div className="border border-slate-400 rounded p-2 bg-slate-50">
                    <div className="text-[11px] text-slate-600">মোট শ্রেণি / জামাত</div>
                    <div className="text-lg font-extrabold text-slate-900">
                      {toBanglaNumber(ilhaqCounts.classBreakdown.length)} টি
                    </div>
                  </div>
                </div>

                {ilhaqCounts.classBreakdown.length > 0 && (
                  <table className="w-full border-collapse border border-slate-600 text-xs">
                    <thead>
                      <tr className="bg-slate-100">
                        <th className="border border-slate-600 px-2 py-1 text-left">শ্রেণি / জামাত</th>
                        <th className="border border-slate-600 px-2 py-1 text-right">সক্রিয় শিক্ষার্থী সংখ্যা</th>
                      </tr>
                    </thead>
                    <tbody>
                      {ilhaqCounts.classBreakdown.map((row) => (
                        <tr key={row.class_id}>
                          <td className="border border-slate-600 px-2 py-1">{row.class_name}</td>
                          <td className="border border-slate-600 px-2 py-1 text-right font-semibold">
                            {toBanglaNumber(row.student_count)} জন
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                )}
              </div>

              <p className="pt-2">
                অতএব, আমাদের মাদরাসাটিকে <strong>{boardName}</strong>-এর অন্তর্ভুক্ত (ইলহাক) / নবায়ন করার জন্য
                বিনীত অনুরোধ জানাচ্ছি।
              </p>

              <div className="pt-10 flex justify-between items-end text-xs">
                <div>তারিখ: {todayBn}</div>
                <div className="text-center w-56">
                  <div className="border-t border-slate-800 pt-1.5 font-bold">মুহতামিমের স্বাক্ষর ও সিল</div>
                  <div>{madrasaDetails.muhtamim_name || madrasaNameBn}</div>
                </div>
              </div>
            </div>
          </PrintLetterpad>
        )}
      </div>
    </div>
  );
}
