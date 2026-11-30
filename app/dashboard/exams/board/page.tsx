import { redirect } from "next/navigation";
import { getBoardExamWorkspaceData } from "@/app/actions/board-exam";
import BoardExamClient from "./BoardExamClient";

export const metadata = {
  title: "বোর্ড পরীক্ষা (বেফাক) | QawmiERP",
};

export default async function BoardExamPage() {
  const data = await getBoardExamWorkspaceData();
  if (!data) {
    redirect("/login");
  }

  return <BoardExamClient initialData={data} />;
}
