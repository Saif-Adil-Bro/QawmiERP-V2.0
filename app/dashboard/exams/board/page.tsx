import { redirect } from "next/navigation";
import { getBoardExamWorkspaceData } from "@/app/actions/board-exam";
import BoardExamClient from "./BoardExamClient";
import ModuleIntro from "@/components/common/ModuleIntro";

export const metadata = {
  title: "বোর্ড পরীক্ষা (বেফাক) | QawmiERP",
};

export default async function BoardExamPage() {
  const data = await getBoardExamWorkspaceData();
  if (!data) {
    redirect("/login");
  }

  return (
    <>
      <ModuleIntro />
      <BoardExamClient initialData={data} />
    </>
  );
}
