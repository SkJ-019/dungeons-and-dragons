import { Table } from "@/components/Table";

export default async function Page({ params }: { params: Promise<{ id: string }> }) {
  return <Table id={(await params).id} />;
}
